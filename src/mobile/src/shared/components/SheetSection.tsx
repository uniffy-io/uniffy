import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, TextStyle, ViewStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { Chip } from "@shared/components/Chip";
import { GUTTER, SPACE } from "@theme/tokens";

/** A labelled group of chips inside a `BottomSheet`. */
export function SheetSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={styles.section}>
      <SheetSectionLabel title={title} />
      <View style={styles.chipWrap}>{children}</View>
    </View>
  );
}

/** The caption over a group of sheet rows or chips. */
export function SheetSectionLabel({
  title,
  style,
}: {
  title: string;
  style?: StyleProp<TextStyle>;
}) {
  return (
    <AppText
      variant="footnote"
      tone="secondary"
      weight="semibold"
      accessibilityRole="header"
      style={style}
    >
      {title}
    </AppText>
  );
}

/** Toggleable pill inside a `SheetSection`. */
export function SheetChip({
  label,
  tint,
  selected,
  onPress,
  children,
  style,
}: {
  label: string;
  /** The colour the chip takes when selected; defaults to the theme accent. */
  tint?: string;
  selected: boolean;
  onPress: () => void;
  /** Leading slot - an avatar, a status icon. */
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Chip
      label={label}
      color={tint}
      selected={selected}
      onPress={onPress}
      leading={children}
      style={style}
    />
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: GUTTER, paddingBottom: SPACE.xl, gap: SPACE.sm },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
});
