import React from "react";
import { StyleSheet, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { CaretDown } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { readableTint } from "@theme/contrast";
import { perPlatform } from "@theme/platform";
import { RADIUS, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";

const HEIGHT = 36;
const SLOP = (perPlatform(TOUCH) - HEIGHT) / 2;

type ChipProps = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: PhosphorIcon;
  /** An avatar or a status glyph in place of the icon. */
  leading?: React.ReactNode;
  count?: number;
  /** A color people picked for this value. It replaces the accent while selected. */
  color?: string;
  /** Marks a chip that opens a menu or a sheet. */
  caret?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  ref?: React.Ref<View>;
};

export function Chip({
  label,
  selected = false,
  onPress,
  icon: Icon,
  leading,
  count,
  color,
  caret = false,
  disabled = false,
  style,
  accessibilityLabel,
  accessibilityHint,
  testID,
  ref,
}: ChipProps) {
  const T = useTheme();
  const fills = useFills();
  const tint = color ? readableTint(color, T) : { fg: T.accentText, bg: T.accentSoft };
  const ink = disabled ? T.textFaint : selected ? tint.fg : T.text;
  const quietInk = disabled ? T.textFaint : selected ? tint.fg : T.textDim;
  const spoken = count === undefined ? label : `${label}, ${count}`;
  const weight = selected ? "fill" : "regular";

  return (
    <Touch
      ref={ref}
      onPress={onPress}
      disabled={disabled || !onPress}
      hitSlop={{ top: SLOP, bottom: SLOP }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? spoken}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected, disabled }}
      testID={testID}
      style={[
        styles.chip,
        { backgroundColor: selected ? tint.bg : fills.control },
        Icon || leading ? styles.withLeading : null,
        caret ? styles.withTrailing : null,
        style,
      ]}
    >
      {leading ?? (Icon ? <Icon key={weight} size={18} color={quietInk} weight={weight} /> : null)}
      <View style={styles.labels}>
        <AppText
          variant="subhead"
          weight={selected ? "semibold" : undefined}
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={{ color: ink }}
        >
          {label}
        </AppText>
        {/* Holds the width of the heavier selected label, so a row of chips does not shift. */}
        <AppText
          variant="subhead"
          weight="semibold"
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={styles.widthHolder}
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          aria-hidden
        >
          {label}
        </AppText>
      </View>
      {count === undefined ? null : (
        <AppText
          variant="subhead"
          maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
          style={{ color: quietInk }}
        >
          {count}
        </AppText>
      )}
      {caret ? <CaretDown size={14} color={quietInk} /> : null}
    </Touch>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: HEIGHT,
    maxWidth: "100%",
    paddingHorizontal: 14,
    borderRadius: RADIUS.chip,
  },
  withLeading: { paddingLeft: 10 },
  withTrailing: { paddingRight: 10 },
  labels: { flexShrink: 1, alignItems: "center" },
  widthHolder: { height: 0, opacity: 0 },
});
