import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { SheetDragArea } from "@shared/components/BottomSheet";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

export interface SheetHeaderAction {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  /** `muted` reads as a secondary escape (Clear, Reset); `primary` commits. */
  tone?: "primary" | "muted";
}

/**
 * Title bar for a `BottomSheet`. Every sheet in the app wears the same one, so
 * a picker and an editor line their titles and actions up the same way.
 */
export function SheetHeader({
  title,
  subtitle,
  actions,
  busy,
}: {
  title: string;
  subtitle?: string;
  actions?: SheetHeaderAction[];
  busy?: boolean;
}) {
  const T = useTheme();

  return (
    <SheetDragArea>
      <View style={styles.row}>
        <View style={styles.titles}>
          <AppText variant="title3" numberOfLines={2} accessibilityRole="header">
            {title}
          </AppText>
          {subtitle ? (
            <AppText variant="footnote" tone="secondary" numberOfLines={2}>
              {subtitle}
            </AppText>
          ) : null}
        </View>
        {busy ? <ActivityIndicator size="small" color={T.accentText} /> : null}
        {actions?.map((action) => (
          <Touch
            key={action.label}
            onPress={action.onPress}
            disabled={action.disabled}
            hitSlop={{ left: SPACE.sm, right: SPACE.sm }}
            style={styles.action}
            accessibilityRole="button"
            accessibilityState={{ disabled: action.disabled }}
          >
            <AppText
              variant={action.tone === "muted" ? "body" : "headline"}
              tone={action.disabled ? "faint" : action.tone === "muted" ? "secondary" : "accent"}
              numberOfLines={1}
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
            >
              {action.label}
            </AppText>
          </Touch>
        ))}
      </View>
    </SheetDragArea>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.lg,
    paddingHorizontal: GUTTER,
    paddingBottom: SPACE.sm,
    minHeight: perPlatform(TOUCH) + SPACE.sm,
  },
  titles: { flex: 1, minWidth: 0, gap: 2 },
  action: { minHeight: perPlatform(TOUCH), justifyContent: "center" },
});
