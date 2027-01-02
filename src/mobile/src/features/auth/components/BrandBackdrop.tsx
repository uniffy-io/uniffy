import React from "react";
import { StyleSheet, View } from "react-native";
import { LinearGradient, type LinearGradientProps } from "expo-linear-gradient";
import { withAlpha } from "@theme/colorUtils";
import { BRAND } from "@theme/theme";

const BLUE = "#4a7dff";

type Bloom = {
  color: string;
  strength: number;
  start: LinearGradientProps["start"];
  end: LinearGradientProps["end"];
};

/** A violet dome with a bloom of each brand color, all gone before the lower half. */
const BLOOMS: Bloom[] = [
  { color: BRAND.violet, strength: 0.55, start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 0.62 } },
  { color: BLUE, strength: 0.35, start: { x: 0, y: 0 }, end: { x: 0.7, y: 0.42 } },
  { color: BRAND.green, strength: 0.28, start: { x: 1, y: 0 }, end: { x: 0.62, y: 0.28 } },
  { color: BRAND.logoOrange, strength: 0.18, start: { x: 1, y: 0.18 }, end: { x: 0.5, y: 0.5 } },
  { color: BRAND.pink, strength: 0.3, start: { x: 0.95, y: 0.06 }, end: { x: 0.25, y: 0.45 } },
];

export function BrandBackdrop() {
  return (
    <View style={[StyleSheet.absoluteFill, styles.ground]} pointerEvents="none">
      {BLOOMS.map(({ color, strength, start, end }) => (
        <LinearGradient
          key={color}
          colors={[withAlpha(color, strength), withAlpha(color, 0)]}
          start={start}
          end={end}
          style={StyleSheet.absoluteFill}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ ground: { backgroundColor: BRAND.midnight } });
