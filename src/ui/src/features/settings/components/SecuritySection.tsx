import { useState } from "react";
import { createClient } from "@connectrpc/connect";
import { unaryTransport } from "@/config/api";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";
import { useAppSelector } from "@/app/hooks";
import { Button } from "@/components/ui/button";
import { SettingGroup, SettingRow } from "@/components/ui/settings";
import { PageHeader, PageContainer, PageSection } from "@/components/ui/page";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  pendingOrganizationNames,
  scanUnsyncedEdits,
  usePendingOrganizations,
  type PendingOrganization,
} from "@/features/auth/hooks/useSignOut";
import { clearPendingDocsFor } from "@/features/realtime";
import {
  clearLocalEncryptedStorage,
  rotateAndClearAll,
  isStorageEncryptionReady,
} from "@/shared/crypto/storageEncryption";
import { MfaSettingsCard } from "@/features/mfa/components/MfaSettingsCard";
import { SessionsSection } from "@/features/settings/components/SessionsSection";
import { toast } from "sonner";

type ClearTarget = "device" | "all";

/** A clear waiting for the user to discard the unsynced edits it would delete. */
interface PendingClear {
  target: ClearTarget;
  organizations: PendingOrganization[];
}

export function SecuritySection() {
  const { user } = useAppSelector((state) => state.auth);
  const listPendingOrganizations = usePendingOrganizations();
  const [clearingDevice, setClearingDevice] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [showConfirmAll, setShowConfirmAll] = useState(false);
  const [pendingClear, setPendingClear] = useState<PendingClear | null>(null);

  const encryptionReady = isStorageEncryptionReady();
  const userId = user?.id ?? null;

  const clearDevice = async () => {
    setClearingDevice(true);
    try {
      await clearLocalEncryptedStorage();
      toast.success("Local cache cleared. Data will reload from the server.");
    } catch {
      toast.error("Failed to clear local cache.");
    } finally {
      setClearingDevice(false);
    }
  };

  const clearAllDevices = async () => {
    setClearingAll(true);
    try {
      const client = createClient(AuthService, unaryTransport);
      const response = await client.rotateCacheKeySeed({});
      if (response.newCacheKeySeed.length > 0 && user) {
        await rotateAndClearAll(new Uint8Array(response.newCacheKeySeed), user.id);
      }
      toast.success("Encryption key rotated. All device caches have been invalidated.");
    } catch {
      toast.error("Failed to rotate encryption key.");
    } finally {
      setClearingAll(false);
      setShowConfirmAll(false);
    }
  };

  const runClear = (target: ClearTarget) =>
    target === "device" ? clearDevice() : clearAllDevices();

  // Both clears delete the realtime rows of every organization, so edits no checkpoint covers
  // yet, in this tab or any other, need the same confirmation as sign-out.
  const requestClear = async (target: ClearTarget) => {
    const setBusy = target === "device" ? setClearingDevice : setClearingAll;
    setBusy(true);
    const unsynced = await scanUnsyncedEdits(userId);
    const organizations = unsynced ? await listPendingOrganizations() : [];
    setBusy(false);
    if (unsynced) {
      setPendingClear({ target, organizations });
      return;
    }
    await runClear(target);
  };

  const discardAndClear = async () => {
    if (!pendingClear) return;
    const { target } = pendingClear;
    setPendingClear(null);
    if (userId) clearPendingDocsFor(userId);
    await runClear(target);
  };

  return (
    <PageContainer>
      <PageHeader title="Security" />

      <MfaSettingsCard />

      <PageSection title="Data on your devices">
        <SettingGroup>
          <SettingRow
            stackOnMobile
            title="Clear this device"
            description={
              encryptionReady
                ? "Removes cached data from this browser. It reloads from the server."
                : "No encrypted cache on this device."
            }
          >
            <Button
              variant="outline"
              size="md"
              onClick={() => void requestClear("device")}
              disabled={!encryptionReady}
              loading={clearingDevice}
            >
              Clear this device
            </Button>
          </SettingRow>
          <SettingRow
            stackOnMobile
            title="Clear all devices"
            description="Replaces your encryption key. Cached data on every device becomes unreadable at the next sign in."
          >
            {!showConfirmAll ? (
              <Button
                variant="destructive"
                size="md"
                onClick={() => setShowConfirmAll(true)}
                disabled={clearingAll}
              >
                Clear all devices
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  size="md"
                  onClick={() => setShowConfirmAll(false)}
                  disabled={clearingAll}
                >
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="md"
                  onClick={() => void requestClear("all")}
                  loading={clearingAll}
                >
                  Confirm
                </Button>
              </div>
            )}
          </SettingRow>
        </SettingGroup>
      </PageSection>

      <SessionsSection />

      <ConfirmDialog
        isOpen={pendingClear !== null}
        onClose={() => {
          setPendingClear(null);
          setShowConfirmAll(false);
        }}
        onConfirm={() => void discardAndClear()}
        title="Discard unsynced edits?"
        message={
          pendingClear && pendingClear.organizations.length > 0
            ? `Edits in ${pendingOrganizationNames(pendingClear.organizations)} have not reached the server yet. Clearing the cache now discards them.`
            : "Some edits have not reached the server yet. Clearing the cache now discards them."
        }
        confirmLabel="Discard and clear"
        cancelLabel="Keep edits"
        variant="warning"
      />
    </PageContainer>
  );
}
