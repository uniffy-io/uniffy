import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewProps, ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface } from "@shared/components/GlassSurface";
import { SPACE } from "@theme/tokens";

/** Where calls speak up over any screen. The root layout puts it on top by its place in the tree. */
export function CallTopStack({ children }: { children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.stack, { top: insets.top + SPACE.sm }]} pointerEvents="box-none">
      {children}
    </View>
  );
}

export function CallTopCard({
  style,
  ...rest
}: Omit<ViewProps, "style"> & { style?: StyleProp<ViewStyle> }) {
  return <GlassSurface radius={24} style={[styles.card, style]} {...rest} />;
}

const styles = StyleSheet.create({
  stack: {
    position: "absolute",
    left: SPACE.md,
    right: SPACE.md,
    gap: SPACE.md,
    alignItems: "center",
  },
  card: { width: "100%", maxWidth: 480, padding: SPACE.md },
});
