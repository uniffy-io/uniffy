import React, { useEffect, useState } from "react";
import { Monitor, MonitorArrowUp } from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { useCall } from "@features/calls/CallContext";
import { isScreenSharePermitted } from "@features/calls/callPermissions";
import { canPublishInCall } from "@features/calls/callPublishing";
import { ControlButton } from "@features/calls/components/ControlButton";
import { ScreenShareQualitySheet } from "@features/calls/components/ScreenShareQualitySheet";
import { useActiveCall } from "@features/calls/useCallsState";

export function ScreenShareButton() {
  const { session, toggleScreenShare } = useCall();
  const { user } = useAuth();
  const call = useActiveCall(session.channelId ?? undefined);
  const [qualityOpen, setQualityOpen] = useState(false);
  // Gated on what the installed binary can actually do: an Android client built
  // before the media-projection permission crashes on capture, and an iOS client
  // without the broadcast extension would publish a share that never gets a frame.
  const [permitted, setPermitted] = useState(false);
  useEffect(() => {
    void isScreenSharePermitted().then(setPermitted);
  }, []);

  if (!permitted || !canPublishInCall(call, user?.id ?? "")) return null;
  return (
    <>
      <ControlButton
        icon={session.screenSharing ? MonitorArrowUp : Monitor}
        tone={session.screenSharing ? "active" : "default"}
        label={session.screenSharing ? "Stop sharing screen" : "Share screen"}
        accessibilityHint="Press and hold to choose the share quality"
        onPress={() => void toggleScreenShare()}
        onLongPress={() => setQualityOpen(true)}
      />
      <ScreenShareQualitySheet visible={qualityOpen} onClose={() => setQualityOpen(false)} />
    </>
  );
}
