import { useState } from "react";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
import { setOrgStorageQuota, fetchOrgStorageUsage } from "@/features/admin/store/adminThunks";
import type { SerializedOrgStorageQuota } from "@/features/admin/store/adminSlice";
import { ByteInput } from "@/features/admin/components/storage/ByteInput";
import { initialOrgQuota, planQuotaRefusal } from "@/features/admin/components/storage/planQuota";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/ui/modal";
import { formatFileSize } from "@/shared/utils/dateFormatting";

interface OrgQuotaEditDialogProps {
  open: boolean;
  onClose: () => void;
}

export function OrgQuotaEditDialog({ open, onClose }: OrgQuotaEditDialogProps) {
  const orgQuota = useAppSelector((state) => state.admin.orgQuota);
  const planQuota = useAppSelector((state) => state.admin.orgPlanQuotaBytes);

  if (!open || !orgQuota) return null;
  return <OrgQuotaForm quota={orgQuota} planQuota={planQuota} onClose={onClose} />;
}

/** Mounts on open so every field starts from the stored quota, never from the last edit. */
function OrgQuotaForm({
  quota,
  planQuota,
  onClose,
}: {
  quota: SerializedOrgStorageQuota;
  /** Set while the plan caps storage: no unlimited, no unenforced, nothing above it. */
  planQuota: number | null;
  onClose: () => void;
}) {
  const dispatch = useAppDispatch();
  const planCapped = planQuota !== null;

  const [orgQuotaBytes, setOrgQuotaBytes] = useState<number | null>(() =>
    initialOrgQuota(quota.orgQuotaBytes, planQuota),
  );
  const [defaultUserQuotaBytes, setDefaultUserQuotaBytes] = useState<number | null>(
    quota.defaultUserQuotaBytes,
  );
  const [warnAtPercent, setWarnAtPercent] = useState(quota.warnAtPercent);
  const [enforce, setEnforce] = useState(planCapped || quota.enforce);
  const [saving, setSaving] = useState(false);

  const orgQuotaError = planQuotaRefusal(orgQuotaBytes, planQuota);

  async function handleSave() {
    if (orgQuotaError) return;
    setSaving(true);
    try {
      await dispatch(
        setOrgStorageQuota({
          orgQuotaBytes,
          defaultUserQuotaBytes,
          warnAtPercent,
          enforce: planCapped || enforce,
        }),
      ).unwrap();
      await dispatch(fetchOrgStorageUsage());
      onClose();
    } catch {
      // The rejected save already raised its toast; the dialog stays open to fix the values.
    } finally {
      setSaving(false);
    }
  }

  function handlePercentChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    if (raw !== "" && !/^\d*$/.test(raw)) return;
    const num = parseInt(raw, 10);
    if (raw === "") {
      setWarnAtPercent(0);
    } else if (!isNaN(num) && num >= 0 && num <= 100) {
      setWarnAtPercent(num);
    }
  }

  return (
    <Modal onClose={onClose} closeDisabled={saving} maxWidth="max-w-lg">
      <ModalHeader title="Edit storage quota" />

      <ModalBody>
        <div>
          <ByteInput
            value={orgQuotaBytes}
            onChange={setOrgQuotaBytes}
            label="Organization storage limit"
            allowUnlimited={!planCapped}
          />
          {orgQuotaError ? (
            <p className="mt-1.5 text-xs text-destructive" role="alert">
              {orgQuotaError}
            </p>
          ) : (
            planCapped && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                Your plan includes {formatFileSize(planQuota)}. You can set a lower limit.
              </p>
            )
          )}
        </div>

        <ByteInput
          value={defaultUserQuotaBytes}
          onChange={setDefaultUserQuotaBytes}
          label="Default per-user limit"
          allowUnlimited
        />

        <div>
          <label className="block text-sm text-muted-foreground mb-1">Warning threshold (%)</label>
          <Input
            type="text"
            inputMode="numeric"
            value={String(warnAtPercent)}
            onChange={handlePercentChange}
          />
          <p className="mt-1.5 text-xs text-muted-foreground">
            Users see a warning when they reach this percentage of their quota.
          </p>
        </div>

        <div>
          <Checkbox
            label="Enforce quotas (block uploads when exceeded)"
            checked={planCapped || enforce}
            onChange={(e) => setEnforce(e.target.checked)}
            disabled={planCapped}
          />
          {planCapped && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              Your plan keeps the storage limit enforced.
            </p>
          )}
        </div>
      </ModalBody>

      <ModalFooter>
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button onClick={handleSave} disabled={saving || orgQuotaError !== null}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
