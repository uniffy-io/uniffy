import { useEffect } from "react";
import { AppState } from "react-native";
import { useAuth } from "@core/providers/AuthContext";
import {
  onKeptTextsCheck,
  onSettleDeviceWrites,
  onUnsyncedEditsCheck,
  onUserSignOut,
} from "@core/auth/sessionEvents";
import { addOnlineListener } from "@core/api/connectivity";
import {
  importChunkedDrafts,
  resumeDraftStorage,
  settleDraftWrites,
} from "@shared/realtime/draftStorage";
import {
  handOffSavedDrafts,
  resumeMobileDrains,
  runMobileDrain,
  settleUnsyncedEdits,
  signOutDrafts,
  stopMobileDrains,
} from "@shared/realtime/drain";
import { listKeptTexts } from "@shared/realtime/keptTexts";

export function useRealtimeDrain(): void {
  const { user, organizationId } = useAuth();
  useEffect(() => onUserSignOut(signOutDrafts), []);
  useEffect(() => onUnsyncedEditsCheck(settleUnsyncedEdits), []);
  useEffect(() => onKeptTextsCheck(listKeptTexts), []);
  useEffect(() => onSettleDeviceWrites(settleDraftWrites), []);
  useEffect(() => {
    if (!user?.id || !organizationId) return;
    resumeDraftStorage(user.id);
    let active = true;
    const isActive = () => active;
    const kick = () => void runMobileDrain(user.id, organizationId, isActive).catch(console.warn);
    void importChunkedDrafts(user.id).catch(console.warn).finally(kick);
    const handOff = handOffSavedDrafts(user.id, organizationId, isActive);
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") kick();
    });
    const online = addOnlineListener((connected) => {
      if (!connected) return;
      resumeMobileDrains();
      kick();
    });
    const interval = setInterval(kick, 30_000);
    return () => {
      active = false;
      clearInterval(interval);
      handOff();
      appState.remove();
      online();
      stopMobileDrains();
    };
  }, [user?.id, organizationId]);
}
