import { useState, useSyncExternalStore } from "react";
import { createClient } from "@connectrpc/connect";
import { syncStorageEncryption, unaryTransport } from "@/config/api";
import { AuthService } from "@uniffy/proto/auth/v1/auth_pb";
import { useAppDispatch, useAppSelector } from "@/app/hooks";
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
import { discardPendingSends } from "@/features/chat/store/chatThunks";
import { clearStoredFilesFilters } from "@/features/files/store/filesFilterStorage";
import { clearPendingDocsFor } from "@/features/realtime";
import { clearRecentItemsForUser } from "@/features/search/utils/recentItems";
import {
  clearLocalEncryptedStorage,
  ENCRYPTION_READY_EVENT,
  ENCRYPTION_TEARDOWN_EVENT,
  isStorageEncryptionReady,
  LocalStorageWipeError,
  rotateStorageKey,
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

function subscribeEncryptionReady(listener: () => void): () => void {
  window.addEventListener(ENCRYPTION_READY_EVENT, listener);
  window.addEventListener(ENCRYPTION_TEARDOWN_EVENT, listener);
  return () => {
    window.removeEventListener(ENCRYPTION_READY_EVENT, listener);
    window.removeEventListener(ENCRYPTION_TEARDOWN_EVENT, listener);
  };
}

export function SecuritySection() {
  const dispatch = useAppDispatch();
  const { user } = useAppSelector((state) => state.auth);
  const listPendingOrganizations = usePendingOrganizations();
  const [clearingDevice, setClearingDevice] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [showConfirmAll, setShowConfirmAll] = useState(false);
  const [pendingClear, setPendingClear] = useState<PendingClear | null>(null);

  const encryptionReady = useSyncExternalStore(subscribeEncryptionReady, isStorageEncryptionReady);
  const userId = user?.id ?? null;

  // The wipe takes the stored rows. These also live in memory and would be stored again.
  const forgetConveniences = () => {
    if (!userId) return;
    clearRecentItemsForUser(userId);
    clearStoredFilesFilters(userId);
  };

  /** True when the wipe worked but another tab still holds up deleting the unreadable rest. */
  const finishWipeLater = (error: unknown): boolean => {
    if (!userId || !(error instanceof LocalStorageWipeError)) return false;
    toast.warning(
      "Your stored data can no longer be read. Close other Uniffy tabs so the rest is deleted too.",
    );
    void syncStorageEncryption(userId);
    return true;
  };

  /** Runs once nothing can stop the wipe, or a failed clear would give up edits for nothing. */
  const discardUnsynced = async () => {
    if (userId) clearPendingDocsFor(userId);
    await dispatch(discardPendingSends());
  };

  const clearDevice = async (discard: boolean) => {
    setClearingDevice(true);
    try {
      forgetConveniences();
      if (discard) await discardUnsynced();
      await clearLocalEncryptedStorage();
      toast.success("Local cache cleared. Data will reload from the server.");
    } catch (error) {
      if (!finishWipeLater(error)) toast.error("Could not clear this browser. Try again.");
    } finally {
      setClearingDevice(false);
    }
  };

  const clearAllDevices = async (discard: boolean) => {
    if (!userId) return;
    setClearingAll(true);
    try {
      forgetConveniences();
      await rotateStorageKey(userId, async () => {
        const client = createClient(AuthService, unaryTransport);
        const response = await client.rotateCacheKeySeed({});
        if (discard) await discardUnsynced();
        return new Uint8Array(response.newCacheKeySeed);
      });
      toast.success("Cached data is cleared on all your devices.");
    } catch (error) {
      if (!finishWipeLater(error)) toast.error("Could not clear your devices. Try again.");
    } finally {
      setClearingAll(false);
      setShowConfirmAll(false);
    }
  };

  const runClear = (target: ClearTarget, discard: boolean) =>
    target === "device" ? clearDevice(discard) : clearAllDevices(discard);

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
    await runClear(target, false);
  };

  const discardAndClear = async () => {
    if (!pendingClear) return;
    const { target } = pendingClear;
    setPendingClear(null);
    await runClear(target, true);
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
            description="Replaces your encryption key. Open devices clear at once, others when they next connect. Edits a device has not synced yet are lost."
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
