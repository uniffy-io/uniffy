import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";

type ProgressBarProps = {
  /** 0 to 100. The text next to the bar says it, so the bar itself is silent. */
  percent: number;
  /**
   * `progress` turns green when all of it is done. `neutral` is a share that is no progress, such
   * as a workload. `accent` runs right now, and `danger` is close to a limit.
   */
  tone?: "progress" | "neutral" | "accent" | "danger";
  style?: StyleProp<ViewStyle>;
};

/** A share of something, below the text that names it. */
export function ProgressBar({ percent, tone = "progress", style }: ProgressBarProps) {
  const T = useTheme();
  const fills = useFills();
  const share = Math.min(100, Math.max(0, percent));
  const color = {
    progress: share === 100 ? T.green : T.textDim,
    neutral: T.textDim,
    accent: T.accent,
    danger: T.danger,
  }[tone];
  return (
    <View style={[styles.track, { backgroundColor: fills.pressed }, style]}>
      <View style={[styles.fill, { width: `${share}%`, backgroundColor: color }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
});
