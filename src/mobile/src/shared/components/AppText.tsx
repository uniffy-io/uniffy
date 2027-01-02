import React from "react";
import { Text } from "react-native";
import type { TextProps } from "react-native";
import { useTheme } from "@shared/hooks/useTheme";
import type { ThemeColors } from "@theme/theme";
import { FONT, TYPE, TYPE_RAMP } from "@theme/typography";
import type { TypeVariant } from "@theme/typography";

export type TextTone = "primary" | "secondary" | "faint" | "accent" | "danger" | "success";

const TONE: Record<TextTone, keyof ThemeColors> = {
  primary: "text",
  secondary: "textDim",
  faint: "textFaint",
  accent: "accentText",
  danger: "red",
  success: "green",
};

type AppTextProps = TextProps & {
  variant?: TypeVariant;
  /** `faint` is for placeholders and disabled labels only. */
  tone?: TextTone;
  weight?: keyof typeof FONT;
  ref?: React.Ref<Text>;
};

/**
 * Text in a role of the type scale. It always sets its size, so a colored word inside a sentence
 * is a plain `Text`, which inherits.
 */
export function AppText({
  variant = "body",
  tone = "primary",
  weight,
  style,
  ...rest
}: AppTextProps) {
  const T = useTheme();
  return (
    <Text
      dynamicTypeRamp={TYPE_RAMP[variant]}
      {...rest}
      style={[
        TYPE[variant],
        { color: T[TONE[tone]] },
        weight ? { fontWeight: FONT[weight] } : null,
        style,
      ]}
    />
  );
}
