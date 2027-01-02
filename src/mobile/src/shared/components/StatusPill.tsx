import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint, softFill } from "@theme/contrast";
import { RADIUS, SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

export type PillTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

type StatusPillProps = {
  label: string;
  tone?: PillTone;
  /** A color people picked for this status or tag, in place of a tone. */
  color?: string;
  icon?: PhosphorIcon;
  /** A shape in place of the icon, for example the glyph of a task status. */
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

/** A state or a tag in one or two words. Not a button, that is a `Chip`. */
export function StatusPill({
  label,
  tone = "neutral",
  color,
  icon: Icon,
  style,
  testID,
}: StatusPillProps) {
  const T = useTheme();
  const fills = useFills();
  const soft = (hue: string) => ({ fg: hue, bg: softFill(hue, T) });
  const tint = color
    ? readableTint(color, T)
    : {
        neutral: { fg: T.textDim, bg: fills.control },
        accent: { fg: T.accentText, bg: T.accentSoft },
        success: soft(T.green),
        warning: soft(T.yellow),
        danger: soft(T.red),
        info: soft(T.blue),
      }[tone];
  return (
    <View style={[styles.pill, { backgroundColor: tint.bg }, style]} testID={testID}>
      {Icon ? <Icon size={14} color={tint.fg} weight="fill" /> : null}
      <AppText
        variant="caption"
        weight="semibold"
        numberOfLines={1}
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
        style={[styles.label, { color: tint.fg }]}
      >
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: SPACE.xs,
    minHeight: 24,
    maxWidth: "100%",
    paddingHorizontal: 10,
    borderRadius: RADIUS.chip,
  },
  label: { flexShrink: 1 },
});
