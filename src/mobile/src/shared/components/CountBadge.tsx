import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { AppText } from "@shared/components/AppText";
import { useTheme } from "@shared/hooks/useTheme";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HEIGHT = 18;

type CountBadgeProps = {
  count: number;
  /** `alert` asks for attention, `accent` counts unread content, `neutral` counts anything. */
  tone?: "alert" | "accent" | "neutral";
  style?: StyleProp<ViewStyle>;
};

/** A count in a small pill. The element it belongs to says the number in its own label. */
export function CountBadge({ count, tone = "alert", style }: CountBadgeProps) {
  const T = useTheme();
  if (count <= 0) return null;
  const [fill, ink] = {
    alert: [T.badge, "#ffffff"],
    accent: [T.accent, T.onAccent],
    neutral: [T.surfaceHigh, T.text],
  }[tone];
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { backgroundColor: fill }, style]}
    >
      <AppText
        variant="micro"
        weight="bold"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        style={{ color: ink }}
      >
        {count > 99 ? "99+" : count}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minHeight: HEIGHT,
    minWidth: HEIGHT,
    borderRadius: HEIGHT / 2,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
});
