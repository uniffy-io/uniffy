import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { floatingShadow } from "@theme/shadow";
import { SPACE } from "@theme/tokens";

/** Side margin of everything in the block at the bottom of a conversation. */
export const COMPOSER_MARGIN = SPACE.md;

/** Solid card on top of the composer: what it answers, a running call, an approval. */
export function ComposerCard({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const T = useTheme();
  return (
    <SurfaceLevelContext.Provider value="card">
      <View style={[styles.card, floatingShadow(3), { backgroundColor: T.surface }, style]}>
        {children}
      </View>
    </SurfaceLevelContext.Provider>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: COMPOSER_MARGIN,
    marginBottom: SPACE.sm,
    borderRadius: 16,
    borderCurve: "continuous",
  },
});
