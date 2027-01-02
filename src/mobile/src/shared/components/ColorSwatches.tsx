import React from "react";
import { StyleSheet, View } from "react-native";
import { Check } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { columnWidth } from "@shared/lib/columnWidth";
import { inkOn } from "@theme/contrast";
import { SPACE } from "@theme/tokens";

const CELL = 48;
const SWATCH = 32;
const RING = 2;

type ColorSwatchesProps = {
  colors: readonly { value: string; name: string }[];
  /** The color before the edit. Another client can have given one that `colors` does not offer. */
  current?: string;
  value: string;
  onChange: (value: string) => void;
};

const isSame = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The color of a tag or a status, five in a row below its label. */
export function ColorSwatches({ colors, current, value, onChange }: ColorSwatchesProps) {
  const T = useTheme();
  const offered =
    !current || colors.some((color) => isSame(color.value, current))
      ? colors
      : [{ value: current, name: "Current color" }, ...colors];
  return (
    <View>
      <AppText variant="footnote" tone="secondary" weight="semibold" style={styles.label}>
        Color
      </AppText>
      <View style={styles.colors} accessibilityRole="radiogroup">
        {offered.map((color) => {
          const selected = isSame(color.value, value);
          return (
            <Touch
              key={color.value}
              borderless
              onPress={() => onChange(color.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={color.name}
              style={styles.cell}
            >
              <View style={[styles.ring, { borderColor: selected ? T.text : "transparent" }]}>
                <View style={[styles.swatch, { backgroundColor: color.value }]}>
                  {selected ? <Check size={16} color={inkOn(color.value)} weight="bold" /> : null}
                </View>
              </View>
            </Touch>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Lines up with the label of a `TextField` above it.
  label: { marginLeft: SPACE.lg, marginBottom: SPACE.xxs },
  colors: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: columnWidth(5), height: CELL, alignItems: "center", justifyContent: "center" },
  ring: { padding: RING, borderWidth: RING, borderRadius: SWATCH },
  swatch: {
    width: SWATCH,
    height: SWATCH,
    borderRadius: SWATCH / 2,
    alignItems: "center",
    justifyContent: "center",
  },
});
