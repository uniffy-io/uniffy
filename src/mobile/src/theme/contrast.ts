import { hexToRgb, isHexColor, mixHex } from "@theme/colorUtils";
import type { ThemeColors } from "@theme/theme";

type AccentTokens = Pick<ThemeColors, "accent" | "onAccent" | "accentText" | "accentSoft">;
type Surfaces = Pick<ThemeColors, "pageBg" | "surface" | "card" | "surfaceHover" | "surfaceHigh">;
type ReadableTint = { fg: string; bg: string };

const WHITE = "#ffffff";
const BLACK = "#000000";
// Midnight of the brand palette, the dark ink for bright fills.
const INK = "#0d111e";

const MIN_TEXT = 4.5;
// Accent text is small and sits on every surface, so it keeps a margin above the minimum.
const MIN_ACCENT_TEXT = { dark: 5, light: 4.6 };
const ACCENT_SOFT_MIX = { dark: 0.24, light: 0.14 };
const HUE_SOFT_MIX = { dark: 0.16, light: 0.14 };
const MIX_STEPS = 50;

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two "#rrggbb" colors, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

/** White or dark ink, whichever reads on a filled color. */
export function inkOn(fill: string): string {
  return contrastRatio(fill, WHITE) >= MIN_TEXT ? WHITE : INK;
}

/** The hue moved toward white or black until it reaches the ratio on every background. */
function legibleOn(hue: string, backgrounds: string[], minimum: number, isDark: boolean): string {
  const target = isDark ? WHITE : BLACK;
  for (let step = 0; step < MIX_STEPS; step++) {
    const candidate = mixHex(hue, target, step / MIX_STEPS);
    if (backgrounds.every((bg) => contrastRatio(candidate, bg) >= minimum)) return candidate;
  }
  return target;
}

export function accentTokens(accent: string, surfaces: Surfaces, isDark: boolean): AccentTokens {
  const mode = isDark ? "dark" : "light";
  const accentSoft = mixHex(surfaces.card, accent, ACCENT_SOFT_MIX[mode]);
  const { pageBg, surface, surfaceHover, surfaceHigh } = surfaces;
  return {
    accent,
    accentSoft,
    onAccent: inkOn(accent),
    accentText: legibleOn(
      accent,
      [pageBg, surface, surfaceHover, surfaceHigh, accentSoft],
      MIN_ACCENT_TEXT[mode],
      isDark,
    ),
  };
}

/** Solid tint of a hue, the fill of a pill or banner that carries text in the same hue. */
export function softFill(hue: string, colors: Surfaces & { isDark: boolean }): string {
  // The gray of a light surface would turn the hue muddy, so there it is mixed into white.
  return colors.isDark
    ? mixHex(colors.surface, hue, HUE_SOFT_MIX.dark)
    : mixHex(WHITE, hue, HUE_SOFT_MIX.light);
}

/**
 * Text and fill for a color people picked: tags, statuses, priorities, calendars. The text also
 * reads on the page and on a surface, for places that print it without the fill.
 */
export function readableTint(
  hex: string | undefined,
  colors: Surfaces & Pick<ThemeColors, "textDim"> & { isDark: boolean },
): ReadableTint {
  if (!isHexColor(hex)) return { fg: colors.textDim, bg: colors.surfaceHover };
  const bg = softFill(hex, colors);
  const fg = legibleOn(hex, [bg, colors.pageBg, colors.surface], MIN_TEXT, colors.isDark);
  return { fg, bg };
}
