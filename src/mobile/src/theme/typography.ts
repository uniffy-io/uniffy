import type { TextProps, TextStyle } from "react-native";
import { perPlatform } from "@theme/platform";

/** Weights of the system font: San Francisco on iOS, Roboto on Android. */
export const FONT = {
  light: "300",
  regular: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
} as const;

export const MONO = perPlatform({ ios: "Menlo", android: "monospace" });

/** Poppins has no Cyrillic glyphs, so it draws the word mark and nothing else. */
export const WORDMARK_FONT = "Poppins_700Bold";

export type TypeVariant =
  | "largeTitle"
  | "title1"
  | "title2"
  | "title3"
  | "headline"
  | "body"
  | "callout"
  | "subhead"
  | "footnote"
  | "caption"
  | "micro";

type TypeStyle = Required<Pick<TextStyle, "fontSize" | "lineHeight" | "fontWeight">>;

function type(
  fontSize: number,
  lineHeight: number,
  fontWeight: (typeof FONT)[keyof typeof FONT],
): TypeStyle {
  return { fontSize, lineHeight, fontWeight };
}

/**
 * Size, line height and weight of every text role. React Native scales both numbers with the text
 * size setting, so never multiply them by fontScale.
 */
export const TYPE: Record<TypeVariant, TypeStyle> = perPlatform({
  ios: {
    largeTitle: type(34, 41, FONT.bold),
    title1: type(28, 34, FONT.bold),
    title2: type(22, 28, FONT.bold),
    title3: type(20, 25, FONT.semibold),
    headline: type(17, 22, FONT.semibold),
    body: type(17, 22, FONT.regular),
    callout: type(16, 21, FONT.regular),
    subhead: type(15, 20, FONT.regular),
    footnote: type(13, 18, FONT.regular),
    caption: type(12, 16, FONT.medium),
    micro: type(11, 13, FONT.semibold),
  },
  android: {
    largeTitle: type(28, 36, FONT.semibold),
    title1: type(24, 32, FONT.semibold),
    title2: type(22, 28, FONT.semibold),
    title3: type(20, 26, FONT.semibold),
    headline: type(16, 22, FONT.semibold),
    body: type(16, 22, FONT.regular),
    callout: type(15, 21, FONT.regular),
    subhead: type(14, 20, FONT.regular),
    footnote: type(13, 18, FONT.regular),
    caption: type(12, 16, FONT.medium),
    micro: type(11, 13, FONT.semibold),
  },
});

/** The iOS text style a role grows with when the reader changes the text size. */
export const TYPE_RAMP: Record<TypeVariant, NonNullable<TextProps["dynamicTypeRamp"]>> = {
  largeTitle: "largeTitle",
  title1: "title1",
  title2: "title2",
  title3: "title3",
  headline: "headline",
  body: "body",
  callout: "callout",
  subhead: "subheadline",
  footnote: "footnote",
  caption: "caption1",
  micro: "caption2",
};

/** Text size limit of bars, chips and badges. Content has none. */
export const CHROME_MAX_FONT_SCALE = 1.35;
