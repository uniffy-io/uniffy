import React, { useState } from "react";
import { Alert, StyleSheet, View } from "react-native";
import {
  CameraRotate,
  Microphone,
  MicrophoneSlash,
  PhoneDisconnect,
  VideoCamera,
  VideoCameraSlash,
} from "phosphor-react-native";
import { useAuth } from "@core/providers/AuthContext";
import { useCall } from "@features/calls/CallContext";
import { AUDIENCE_MESSAGE, canPublishInCall } from "@features/calls/callPublishing";
import { AudioRouteSheet, audioRouteIcon } from "@features/calls/components/AudioRouteSheet";
import { ControlButton } from "@features/calls/components/ControlButton";
import { useAudioOutputs } from "@features/calls/useAudioOutputs";
import { useActiveCall } from "@features/calls/useCallsState";

/** Microphone and camera, on the call screen and in the strip of a minimized call. */
export function MediaButtons({ bare = false }: { bare?: boolean }) {
  const { session, toggleMic, toggleCamera } = useCall();
  const { user } = useAuth();
  const call = useActiveCall(session.channelId ?? undefined);
  const canPublish = canPublishInCall(call, user?.id ?? "");
  const hint = canPublish ? undefined : AUDIENCE_MESSAGE;
  return (
    <>
      <ControlButton
        bare={bare}
        icon={session.micEnabled ? Microphone : MicrophoneSlash}
        tone={session.micEnabled ? "default" : "off"}
        disabled={!canPublish}
        onPress={() => void toggleMic()}
        label={session.micEnabled ? "Mute microphone" : "Unmute microphone"}
        accessibilityHint={hint}
      />
      <ControlButton
        bare={bare}
        icon={session.cameraEnabled ? VideoCamera : VideoCameraSlash}
        tone={session.cameraEnabled ? "active" : "default"}
        disabled={!canPublish}
        onPress={() => void toggleCamera()}
        label={session.cameraEnabled ? "Turn camera off" : "Turn camera on"}
        accessibilityHint={hint}
      />
    </>
  );
}

export function CallControls({ canModerate }: { canModerate: boolean }) {
  const { session, flipCamera, leaveCall, endCallForAll } = useCall();
  const [routeOpen, setRouteOpen] = useState(false);
  const { outputs, selected } = useAudioOutputs(true);
  const activeRoute = outputs.find((route) => route.id === selected) ?? outputs[0];

  const leave = () => {
    // Hosts choose between leaving and ending for everyone (web parity);
    // everyone else leaves immediately.
    if (!canModerate) {
      void leaveCall();
      return;
    }
    Alert.alert("End call", "When you leave, the others can go on.", [
      { text: "Leave call", onPress: () => void leaveCall() },
      {
        text: "End call for everyone",
        style: "destructive",
        onPress: () => void endCallForAll(),
      },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  return (
    <View style={styles.row}>
      <MediaButtons />
      {session.cameraEnabled ? (
        <ControlButton icon={CameraRotate} label="Flip camera" onPress={() => void flipCamera()} />
      ) : null}
      <ControlButton
        icon={audioRouteIcon(activeRoute?.id)}
        label={activeRoute ? `Audio output: ${activeRoute.label}` : "Choose audio output"}
        onPress={() => setRouteOpen(true)}
      />
      <ControlButton icon={PhoneDisconnect} tone="danger" label="Leave call" onPress={leave} />
      <AudioRouteSheet visible={routeOpen} onClose={() => setRouteOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-evenly" },
});
