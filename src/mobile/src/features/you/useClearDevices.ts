import { useCallback, useState } from "react";
import { Alert } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { authApi } from "@core/auth/authApi";
import { findUnsyncedEdits } from "@core/auth/sessionEvents";
import { clearStorageKeys } from "@core/auth/storageKey";
import { useAuth } from "@core/providers/AuthContext";
import type { UnsyncedEditsWording } from "@features/auth/unsyncedEdits";
import { confirmDiscardUnsyncedEdits } from "@features/auth/unsyncedEditsPrompt";
import { discardPendingSends } from "@features/chat/useChatMutations";
import { userFacingError } from "@shared/lib/userFacingError";
import { clearChunkedDrafts } from "@shared/realtime/chunkedDrafts";

const CLEAR_WORDING: UnsyncedEditsWording = {
  action: "Clearing your devices",
  alternative: "clear your devices to delete them",
  discardLabel: "Discard and clear",
};

function confirmClear(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      "Clear all devices?",
      "Data stored on your phones and browsers is deleted and loads again from the server. Edits a device has not synced yet are lost.",
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Clear devices", style: "destructive", onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false) },
    );
  });
}

/** Replaces the storage seed, which makes the stored data on every device of the user unreadable. */
export function useClearDevices(): { clearDevices: () => Promise<void>; clearing: boolean } {
  const { user, organizationId, selectOrganization } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();
  const [clearing, setClearing] = useState(false);
  const clearDevices = useCallback(async () => {
    if (!userId || !(await confirmClear())) return;
    setClearing(true);
    try {
      const unsynced = await findUnsyncedEdits(userId);
      if (unsynced) {
        const discard = await confirmDiscardUnsyncedEdits({
          edits: unsynced,
          currentOrganizationId: organizationId,
          selectOrganization,
          wording: CLEAR_WORDING,
        });
        if (!discard) return;
      }
      await clearStorageKeys(
        userId,
        async () => (await authApi.rotateCacheKeySeed()).newCacheKeySeed,
        async () => {
          await clearChunkedDrafts(userId);
          if (unsynced) await discardPendingSends(userId, queryClient);
        },
      );
      Alert.alert(
        "Devices cleared",
        "Stored data is cleared. Devices that are offline clear when they connect.",
      );
    } catch (error) {
      Alert.alert("Could not clear your devices", userFacingError(error, "Try again."));
    } finally {
      setClearing(false);
    }
  }, [organizationId, queryClient, selectOrganization, userId]);
  return { clearDevices, clearing };
}
