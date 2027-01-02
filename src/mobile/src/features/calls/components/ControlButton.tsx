import React from "react";
import { Platform, StyleSheet } from "react-native";
import * as Haptics from "expo-haptics";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { withAlpha } from "@theme/colorUtils";
import { inkOn } from "@theme/contrast";
import { perPlatform } from "@theme/platform";
import { TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const TARGET = perPlatform(TOUCH);

export function tick() {
  if (Platform.OS === "web") return;
  Haptics.selectionAsync().catch(() => {});
}

type ControlTone = "default" | "active" | "off" | "danger" | "success";

type ControlButtonProps = {
  icon: PhosphorIcon;
  label: string;
  onPress: () => void;
  onLongPress?: () => void;
  /** `active` for something that is on, `off` for the muted microphone. */
  tone?: ControlTone;
  size?: number;
  /** No circle behind the icon, for the narrow strip. */
  bare?: boolean;
  /** A number next to the icon. */
  count?: number;
  disabled?: boolean;
  accessibilityHint?: string;
};

/** Round button of a call. Each press gives a short tick, so it works without looking. */
export function ControlButton({
  icon: Icon,
  label,
  onPress,
  onLongPress,
  tone = "default",
  size = 52,
  bare = false,
  count,
  disabled = false,
  accessibilityHint,
}: ControlButtonProps) {
  const T = useTheme();
  const { fill, ink } = {
    default: { fill: withAlpha(T.text, 0.1), ink: T.text },
    active: { fill: T.accentSoft, ink: T.accentText },
    off: { fill: withAlpha(T.red, 0.16), ink: T.red },
    danger: { fill: T.danger, ink: inkOn(T.danger) },
    success: { fill: T.success, ink: inkOn(T.success) },
  }[tone];
  const box = bare ? TARGET : size;
  return (
    <Touch
      style={[
        styles.button,
        { minWidth: box, height: box, borderRadius: box / 2 },
        count !== undefined && styles.counted,
        !bare && { backgroundColor: fill },
        disabled && styles.disabled,
      ]}
      onPress={() => {
        tick();
        onPress();
      }}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={Math.max(0, (TARGET - box) / 2)}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: tone === "active" }}
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
    >
      <Icon
        key={tone}
        size={box >= 52 ? 24 : box > 40 ? 22 : 18}
        color={ink}
        weight={tone === "default" ? "regular" : "fill"}
      />
      {count === undefined ? null : (
        <AppText
          variant="subhead"
          weight="semibold"
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={{ color: ink }}
        >
          {count}
        </AppText>
      )}
    </Touch>
  );
}

const styles = StyleSheet.create({
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  counted: { paddingHorizontal: 12 },
  disabled: { opacity: 0.4 },
});
