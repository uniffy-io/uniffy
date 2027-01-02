import React from "react";
import { PhoneDisconnect } from "phosphor-react-native";
import { useCall } from "@features/calls/CallContext";
import { CALL_END_COPY } from "@features/calls/callErrors";
import { CallDialog } from "@features/calls/components/CallDialog";
import { openRoute } from "@shared/navigation/openRoute";

export function CallEndedNotice() {
  const { endedInfo, clearEndedInfo, rejoin } = useCall();

  if (!endedInfo) return null;
  const canRejoin = endedInfo.cause === "CONNECTION_LOST" || endedInfo.cause === "NETWORK_LOST";

  return (
    <CallDialog
      icon={PhoneDisconnect}
      live={false}
      message={CALL_END_COPY[endedInfo.cause]}
      primary={
        canRejoin
          ? { label: "Rejoin", accessibilityLabel: "Rejoin call", onPress: () => void rejoin() }
          : {
              label: "View summary",
              accessibilityLabel: "View call summary",
              onPress: () => {
                const id = endedInfo.callId;
                clearEndedInfo();
                openRoute(`/calls/${id}`);
              },
            }
      }
      secondary={{
        label: canRejoin ? "Leave" : "OK",
        accessibilityLabel: "Dismiss",
        onPress: clearEndedInfo,
      }}
      onClose={clearEndedInfo}
    />
  );
}
