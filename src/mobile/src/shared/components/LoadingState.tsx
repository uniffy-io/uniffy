import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { DimensionValue } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { OfflineLine, OfflineState } from "@shared/components/OfflineState";
import { useFills } from "@shared/components/surfaceLevel";
import { useOffline } from "@shared/hooks/useOffline";
import { perPlatform } from "@theme/platform";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";

// A fast answer should not flash a skeleton.
const APPEAR_MS = 200;
const PULSE_MS = 900;
const WIDTHS: [DimensionValue, DimensionValue][] = [
  ["54%", "76%"],
  ["38%", "62%"],
  ["66%", "44%"],
  ["46%", "70%"],
];

type LoadingStateProps = {
  rows?: number;
  /** What the rows of this list start with. */
  leading?: "person" | "tile" | "none";
  /** The rest of the page stands without it. */
  part?: boolean;
};

/** Quiet rows in the place where the list will be. Without a network it says so instead. */
export function LoadingState({ rows = 8, leading = "tile", part = false }: LoadingStateProps) {
  const { control } = useFills();
  const reducedMotion = useReducedMotion();
  const offline = useOffline();
  const [visible, setVisible] = useState(false);
  const pulse = useSharedValue(1);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), APPEAR_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!reducedMotion) pulse.set(withRepeat(withTiming(0.5, { duration: PULSE_MS }), -1, true));
  }, [pulse, reducedMotion]);

  const style = useAnimatedStyle(() => ({ opacity: pulse.get() }));
  const fill = { backgroundColor: control };

  if (visible && offline) return part ? <OfflineLine /> : <OfflineState />;
  return (
    <View
      style={styles.wrap}
      accessible
      accessibilityLabel="Loading"
      accessibilityState={{ busy: true }}
    >
      {visible ? (
        <Animated.View style={style}>
          {Array.from({ length: rows }, (_, index) => {
            const [title, subtitle] = WIDTHS[index % WIDTHS.length];
            return (
              <View key={index} style={styles.row}>
                {leading === "none" ? null : (
                  <View style={[styles.leading, leading === "person" && styles.round, fill]} />
                )}
                <View style={styles.lines}>
                  <View style={[styles.title, fill, { width: title }]} />
                  <View style={[styles.subtitle, fill, { width: subtitle }]} />
                </View>
              </View>
            );
          })}
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    minHeight: perPlatform({ ios: 64, android: 72 }),
    paddingHorizontal: GUTTER,
  },
  leading: { width: 40, height: 40, borderRadius: RADIUS.tile },
  round: { borderRadius: 20 },
  lines: { flex: 1, gap: SPACE.sm },
  title: { height: 14, borderRadius: 7 },
  subtitle: { height: 11, borderRadius: 6 },
});
