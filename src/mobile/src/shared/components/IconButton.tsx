import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { CountBadge } from "@shared/components/CountBadge";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import type { TouchProps } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { perPlatform } from "@theme/platform";
import { TOUCH } from "@theme/tokens";

const TARGET = perPlatform(TOUCH);
const FILLED_SIZE = 40;
const RIPPLE_RADIUS = 20;
// Where the badge starts on the icon, and how far it may go past the target. At the end of a header
// the target ends 4 before the edge of the screen.
const BADGE = { left: 13, up: 6, past: 2 };

export type IconButtonProps = {
  icon: PhosphorIcon;
  /** Spoken by the screen reader. The badge count is added to it. */
  label: string;
  onPress?: () => void;
  /** `plain` is a bare icon in a full size target. `soft` and `accent` draw a circle behind it. */
  kind?: "plain" | "soft" | "accent";
  tone?: "primary" | "secondary" | "success" | "danger";
  badge?: number;
  /** `neutral` for a number that asks for nothing. */
  badgeTone?: "alert" | "neutral";
  active?: boolean;
  disabled?: boolean;
  /** Diameter of the circle. The target stays full size. */
  size?: number;
  iconSize?: number;
  style?: StyleProp<ViewStyle>;
} & Pick<
  TouchProps,
  "ref" | "testID" | "onLongPress" | "accessibilityHint" | "accessibilityState" | "hitSlop"
>;

export function IconButton({
  icon: Icon,
  label,
  onPress,
  kind = "plain",
  tone = "primary",
  badge = 0,
  badgeTone,
  active = false,
  disabled = false,
  size = FILLED_SIZE,
  iconSize,
  style,
  accessibilityState,
  hitSlop,
  ...rest
}: IconButtonProps) {
  const T = useTheme();
  const fills = useFills();
  const plain = kind === "plain";
  const box = plain ? TARGET : size;
  const slop = Math.max(0, (TARGET - box) / 2);
  const glyph = iconSize ?? (plain ? 24 : Math.round(box / 2));
  const margin = (box - glyph) / 2;

  const toneInk = { primary: T.text, secondary: T.textDim, success: T.green, danger: T.red }[tone];
  let ink = kind === "accent" ? T.onAccent : active ? T.accentText : toneInk;
  let fill = { plain: undefined, soft: active ? T.accentSoft : fills.control, accent: T.accent }[
    kind
  ];
  if (disabled) {
    ink = T.textFaint;
    fill = plain ? undefined : fills.control;
  }
  const weight = active || (plain && tone === "success") ? "fill" : "regular";

  return (
    <Touch
      {...rest}
      onPress={onPress}
      disabled={disabled}
      borderless={plain}
      rippleRadius={RIPPLE_RADIUS}
      hitSlop={hitSlop ?? (slop || undefined)}
      accessibilityRole="button"
      accessibilityLabel={badge > 0 ? `${label}, ${badge}` : label}
      accessibilityState={{ disabled, selected: active || undefined, ...accessibilityState }}
      style={[
        styles.button,
        { width: box, height: box },
        !plain && { borderRadius: box / 2, backgroundColor: fill },
        style,
      ]}
    >
      {/* react-native-svg paints a path that is swapped in place black, so a weight remounts. */}
      <Icon key={weight} size={glyph} color={ink} weight={weight} />
      {badge > 0 ? (
        <View pointerEvents="none" style={[styles.badge, { top: margin - BADGE.up }]}>
          {/* Gives way when a long count would leave the screen. */}
          <View style={{ flexShrink: 1, width: margin + BADGE.left }} />
          <CountBadge count={badge} tone={badgeTone} style={badge > 99 && styles.long} />
        </View>
      ) : null}
    </Touch>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", left: 0, right: -BADGE.past, flexDirection: "row" },
  long: { paddingHorizontal: 3 },
});
