import React from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { perPlatform } from "@theme/platform";

const DOT = 12;
// As wide as the icon of a row, so it lines up with rows that have one.
const SLOT = perPlatform({ ios: 22, android: 24 });

/** The color people gave a tag, a calendar or a category, next to its name. */
export function ColorDot({
  color,
  bare = false,
}: {
  color: string;
  /** Without the room around it, for a chip. */
  bare?: boolean;
}) {
  const T = useTheme();
  const dot = <View style={[styles.dot, { backgroundColor: readableTint(color, T).fg }]} />;
  return bare ? dot : <View style={styles.slot}>{dot}</View>;
}

const styles = StyleSheet.create({
  slot: { width: SLOT, height: SLOT, alignItems: "center", justifyContent: "center" },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
});
