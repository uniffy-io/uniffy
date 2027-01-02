import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";
import { perPlatform } from "@theme/platform";
import { RADIUS, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HEIGHT = { regular: perPlatform({ ios: 50, android: 48 }), small: 36 };
const ICON_SIZE = { regular: 20, small: 18 };

type ButtonKind = "primary" | "secondary" | "plain" | "danger";

type ButtonProps = {
  label: string;
  onPress: () => void;
  kind?: ButtonKind;
  size?: "regular" | "small";
  icon?: PhosphorIcon;
  /** Shows a spinner in place of the label and keeps the width. Presses are ignored. */
  busy?: boolean;
  disabled?: boolean;
  /** Takes the whole width. Without it the button hugs its label and centers itself. */
  full?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
};

export function Button({
  label,
  onPress,
  kind = "primary",
  size = "regular",
  icon: Icon,
  busy = false,
  disabled = false,
  full = false,
  style,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: ButtonProps) {
  const T = useTheme();
  const fills = useFills();
  const height = HEIGHT[size];
  const slop = Math.max(0, (perPlatform(TOUCH) - height) / 2);

  const enabledLook = {
    primary: { fill: T.accent, ink: T.onAccent },
    secondary: { fill: fills.control, ink: T.text },
    plain: { fill: undefined, ink: T.accentText },
    danger: { fill: T.danger, ink: "#ffffff" },
  }[kind];
  // A tint and no solid color, so it shows on every surface and does not look like a field.
  const { fill, ink } = disabled
    ? { fill: kind === "plain" ? undefined : withAlpha(T.text, 0.12), ink: T.textFaint }
    : enabledLook;

  return (
    <Touch
      onPress={onPress}
      disabled={disabled || busy}
      hitSlop={slop ? { top: slop, bottom: slop } : undefined}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy }}
      testID={testID}
      style={[
        styles.button,
        {
          minHeight: height,
          paddingHorizontal: size === "small" ? SPACE.lg - 2 : SPACE.xl,
          backgroundColor: fill,
        },
        full ? styles.full : styles.hug,
        style,
      ]}
    >
      {/* Android ends the app when a view that it left out comes and goes with the spinner. */}
      <View collapsable={false} style={[styles.content, busy && styles.hidden]}>
        {Icon ? <Icon size={ICON_SIZE[size]} color={ink} /> : null}
        <AppText
          variant={size === "small" ? "subhead" : "headline"}
          weight="semibold"
          numberOfLines={2}
          maxFontSizeMultiplier={size === "small" ? CHROME_MAX_FONT_SCALE : undefined}
          style={[styles.label, { color: ink }]}
        >
          {label}
        </AppText>
      </View>
      {busy ? (
        <View style={styles.spinner} pointerEvents="none">
          <ActivityIndicator size="small" color={ink} />
        </View>
      ) : null}
    </Touch>
  );
}

const styles = StyleSheet.create({
  button: {
    borderRadius: RADIUS.chip,
    paddingVertical: SPACE.xs,
    alignItems: "center",
    justifyContent: "center",
  },
  full: { alignSelf: "stretch" },
  hug: { alignSelf: "center" },
  content: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: SPACE.sm,
    maxWidth: "100%",
  },
  label: { flexShrink: 1, textAlign: "center" },
  hidden: { opacity: 0 },
  spinner: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
