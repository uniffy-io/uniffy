import React from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { ListGroup } from "@shared/components/ListGroup";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenScroll } from "@shared/components/ScreenScroll";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { ToggleRow } from "@shared/components/ToggleRow";
import { SPACE } from "@theme/tokens";
import {
  useCameraOn,
  useJoinMuted,
  usePreferredCamera,
  useRingtoneEnabled,
} from "@features/calls/callPrefs";

const CAMERAS = [
  { value: "user" as const, label: "Front" },
  { value: "environment" as const, label: "Back" },
];

export function CallPreferencesScreen() {
  const [ring, setRing] = useRingtoneEnabled();
  const [muted, setMuted] = useJoinMuted();
  const [camera, setCamera] = useCameraOn();
  const [facing, setFacing] = usePreferredCamera();

  return (
    <Screen background="grouped" header={<ScreenHeader title="Calls" />}>
      <ScreenScroll>
        <ListGroup title="Incoming">
          <ToggleRow
            label="Ringtone"
            sub="Play a sound when someone calls you"
            value={ring}
            onValueChange={setRing}
          />
        </ListGroup>

        <ListGroup
          title="Joining"
          footer="These defaults belong to this device. You can still change them before you join. Speaker or headset is chosen in the call setup, and the last choice is remembered."
        >
          <ToggleRow
            label="Join muted"
            sub="Start with the microphone off"
            value={muted}
            onValueChange={setMuted}
          />
          <ToggleRow
            label="Start with camera on"
            sub="You see a preview before you join"
            value={camera}
            onValueChange={setCamera}
          />
          <View style={styles.choice}>
            <AppText>Camera</AppText>
            <SegmentedControl
              items={CAMERAS}
              value={facing}
              onChange={setFacing}
              accessibilityLabel="Camera"
            />
          </View>
        </ListGroup>
      </ScreenScroll>
    </Screen>
  );
}

const styles = StyleSheet.create({
  choice: { padding: SPACE.lg, gap: SPACE.md },
});
