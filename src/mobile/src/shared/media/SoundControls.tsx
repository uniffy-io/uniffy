import React, { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { GestureResponderEvent } from "react-native";
import { Pause, Play } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { IconButton } from "@shared/components/IconButton";
import { useTheme } from "@shared/hooks/useTheme";
import { formatDuration } from "@shared/media/formatDuration";
import type { Playing } from "@shared/media/usePlayback";
import { perPlatform } from "@theme/platform";
import { SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const BUTTON = 40;
const LINE = 4;
const KNOB = 14;
const STEP_SECONDS = 10;

/** Play, a line to seek on, and the time. */
export function SoundControls({
  playing,
  name,
  duration: knownDuration,
  button = BUTTON,
}: {
  playing: Playing;
  name: string;
  /** In seconds, from the server. The player knows it after the first press. */
  duration?: number;
  button?: number;
}) {
  const T = useTheme();
  const { state, position, toggle, seek } = playing;
  const duration = state?.duration || knownDuration || 0;
  const starting = state?.phase === "starting";
  return (
    <View style={styles.row}>
      {starting ? (
        <View
          style={[
            styles.waiting,
            { width: button, height: button, borderRadius: button / 2, backgroundColor: T.accent },
          ]}
        >
          <ActivityIndicator color={T.onAccent} accessibilityLabel={`Loading ${name}`} />
        </View>
      ) : (
        <IconButton
          icon={state?.playing ? Pause : Play}
          label={`${state?.playing ? "Pause" : "Play"} ${name}`}
          kind="accent"
          size={button}
          onPress={toggle}
        />
      )}
      <SeekLine
        name={name}
        position={Math.min(position, duration)}
        duration={duration}
        onSeek={starting ? undefined : seek}
      />
      <AppText
        variant="caption"
        tone="secondary"
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        style={styles.time}
      >
        {formatDuration(position)}
        {duration ? ` / ${formatDuration(duration)}` : ""}
      </AppText>
    </View>
  );
}

function SeekLine({
  name,
  position,
  duration,
  onSeek,
}: {
  name: string;
  position: number;
  duration: number;
  onSeek?: (seconds: number) => void;
}) {
  const T = useTheme();
  const width = useRef(0);
  const start = useRef(0);
  const [held, setHeld] = useState<number | null>(null);
  const enabled = !!onSeek && duration > 0;
  const share = duration > 0 ? (held ?? position) / duration : 0;

  const at = (x: number) =>
    width.current > 0 ? Math.min(1, Math.max(0, x / width.current)) * duration : 0;
  const step = (by: number) => onSeek?.(Math.min(duration, Math.max(0, position + by)));

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={`Position in ${name}`}
      accessibilityValue={{ text: `${formatDuration(position)} of ${formatDuration(duration)}` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (enabled) step(nativeEvent.actionName === "increment" ? STEP_SECONDS : -STEP_SECONDS);
      }}
      style={styles.target}
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width;
      }}
      onStartShouldSetResponder={() => enabled}
      // The list around it may not take the finger away for a scroll.
      onResponderTerminationRequest={() => false}
      onResponderGrant={({ nativeEvent }: GestureResponderEvent) => {
        start.current = nativeEvent.locationX - nativeEvent.pageX;
        setHeld(at(nativeEvent.locationX));
      }}
      onResponderMove={({ nativeEvent }: GestureResponderEvent) =>
        setHeld(at(nativeEvent.pageX + start.current))
      }
      onResponderRelease={({ nativeEvent }: GestureResponderEvent) => {
        onSeek?.(at(nativeEvent.pageX + start.current));
        setHeld(null);
      }}
      onResponderTerminate={() => setHeld(null)}
    >
      <View pointerEvents="none" style={[styles.line, { backgroundColor: T.outline }]}>
        <View style={[styles.line, { backgroundColor: T.accentText, width: `${share * 100}%` }]} />
        <View style={[styles.knob, { backgroundColor: T.accentText, left: `${share * 100}%` }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: SPACE.md },
  waiting: { alignItems: "center", justifyContent: "center" },
  target: { flex: 1, height: perPlatform(TOUCH), justifyContent: "center" },
  line: { height: LINE, borderRadius: LINE / 2 },
  knob: {
    position: "absolute",
    top: (LINE - KNOB) / 2,
    marginLeft: -KNOB / 2,
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
  },
  time: { fontVariant: ["tabular-nums"] },
});
