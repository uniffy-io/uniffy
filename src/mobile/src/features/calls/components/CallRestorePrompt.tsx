import React from "react";
import { Phone } from "phosphor-react-native";
import { useCall } from "@features/calls/CallContext";
import { CallDialog } from "@features/calls/components/CallDialog";

// Shown on a cold start when the process was killed during a call that is still
// running. Rejoining comes back muted with the camera off, since the user has
// said nothing about what to publish this time.
export function CallRestorePrompt() {
  const { restorable, restoreCall, dismissRestore } = useCall();

  if (!restorable) return null;

  return (
    <CallDialog
      icon={Phone}
      live
      message="A call you were in is still going"
      primary={{
        label: "Rejoin",
        accessibilityLabel: "Rejoin call",
        onPress: () => void restoreCall(),
      }}
      secondary={{ label: "Not now", accessibilityLabel: "Dismiss", onPress: dismissRestore }}
      onClose={dismissRestore}
    />
  );
}
