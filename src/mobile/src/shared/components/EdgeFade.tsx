import React from "react";
import { StyleSheet } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useFills } from "@shared/components/surfaceLevel";
import { liquidGlass } from "@shared/lib/liquidGlass";
import { withAlpha } from "@theme/colorUtils";

// Glass needs something behind it to bend, so there the fade stays weaker.
const STRENGTH = liquidGlass ? 0.55 : 0.85;

type EdgeFadeProps = {
  edge: "top" | "bottom";
  /** Height of what floats at this edge plus 24. */
  height: number;
};

/** Fades content toward an edge of the screen, between the content and what floats over it. */
export function EdgeFade({ edge, height }: EdgeFadeProps) {
  const { background } = useFills();
  // Eased, since a straight ramp shows a visible line where it starts.
  const stops = [0, 0.16, 0.5, 0.84, 1].map((part) => withAlpha(background, part * STRENGTH));
  const locations = [0, 0.25, 0.5, 0.75, 1] as const;
  const colors = (edge === "bottom" ? stops : [...stops].reverse()) as [
    string,
    string,
    ...string[],
  ];
  return (
    <LinearGradient
      pointerEvents="none"
      colors={colors}
      locations={locations}
      style={[styles.fade, edge === "top" ? styles.top : styles.bottom, { height }]}
    />
  );
}

const styles = StyleSheet.create({
  fade: { position: "absolute", left: 0, right: 0 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
