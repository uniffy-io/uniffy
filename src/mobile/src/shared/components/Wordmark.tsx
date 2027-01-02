import React from "react";
import { Text } from "react-native";
import { Poppins_700Bold } from "@expo-google-fonts/poppins/700Bold";
import { useFonts } from "expo-font";
import { useTheme } from "@shared/hooks/useTheme";
import { BRAND } from "@theme/theme";
import { WORDMARK_FONT } from "@theme/typography";

export const WORDMARK_FONT_SOURCE = { [WORDMARK_FONT]: Poppins_700Bold };

type WordmarkProps = {
  size: number;
  /** `brand` is the light mark on the brand background, `text` follows the theme. */
  tone?: "brand" | "text";
};

export function Wordmark({ size, tone = "text" }: WordmarkProps) {
  const T = useTheme();
  const [loaded, error] = useFonts(WORDMARK_FONT_SOURCE);
  return (
    <Text
      maxFontSizeMultiplier={1}
      style={{
        fontFamily: loaded ? WORDMARK_FONT : undefined,
        fontWeight: error ? "700" : undefined,
        fontSize: size,
        color: tone === "brand" ? BRAND.white : T.textBright,
        opacity: loaded || error ? 1 : 0,
      }}
    >
      uniffy
    </Text>
  );
}
