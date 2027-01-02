import { describe, expect, it } from "vitest";
import { hslToHex } from "@theme/colorUtils";
import { accentTokens, contrastRatio, readableTint, softFill } from "@theme/contrast";
import {
  ACCENT_PRESETS,
  BRAND,
  DARK,
  DEFAULT_ACCENT_HSL,
  LIGHT,
  STATUS_PALETTE,
  type ThemeColors,
} from "@theme/theme";

const THEMES = {
  dark: { ...DARK, isDark: true },
  light: { ...LIGHT, isDark: false },
};
type Mode = keyof typeof THEMES;
type Token = keyof ThemeColors;

const MODES: Mode[] = ["dark", "light"];
const SURFACES = ["pageBg", "surface", "surfaceHover", "surfaceHigh"] as const;
const WHITE = "#ffffff";

// Two decimals, the precision the minimums are written in.
const ratio = (a: string, b: string) => Math.round(contrastRatio(a, b) * 100) / 100;

// Minimum on the page, a surface, a raised surface and a high surface, in that order.
const ON_SURFACES: Record<Mode, Partial<Record<Token, [number, number, number, number]>>> = {
  dark: {
    text: [17.58, 15.33, 13.02, 10.47],
    textBright: [17.58, 15.33, 13.02, 10.47],
    textDim: [10.1, 8.8, 7.47, 6.02],
    textFaint: [6.74, 5.87, 4.99, 4.01],
    accentText: [8.65, 7.54, 6.4, 5.15],
    outline: [5.85, 5.1, 4.33, 3.48],
    green: [10.92, 9.52, 8.08, 6.51],
    orange: [9.52, 8.3, 7.05, 5.67],
    blue: [8.78, 7.66, 6.5, 5.23],
    red: [8.48, 7.39, 6.28, 5.05],
    pink: [10.42, 9.08, 7.71, 6.21],
    yellow: [12.32, 10.74, 9.12, 7.34],
    cyan: [11.07, 9.65, 8.2, 6.6],
    group: [8.41, 7.33, 6.22, 5.01],
  },
  light: {
    text: [17.9, 15.89, 14.66, 13.47],
    textBright: [17.9, 15.89, 14.66, 13.47],
    textDim: [7.77, 6.9, 6.37, 5.85],
    textFaint: [5.38, 4.77, 4.41, 4.05],
    accentText: [6.12, 5.43, 5.01, 4.6],
    outline: [4.1, 3.64, 3.36, 3.08],
    green: [6.56, 5.83, 5.38, 4.94],
    orange: [6.9, 6.13, 5.66, 5.2],
    blue: [7.06, 6.27, 5.79, 5.31],
    red: [6.69, 5.94, 5.48, 5.03],
    pink: [7.08, 6.29, 5.8, 5.33],
    yellow: [6.92, 6.14, 5.67, 5.21],
    cyan: [7.31, 6.49, 5.99, 5.5],
    group: [7.22, 6.41, 5.92, 5.44],
  },
};

const ON_ACCENT_SOFT: Record<Mode, Partial<Record<Token, number>>> = {
  dark: { text: 12.28, textDim: 7.05, accentText: 6.04 },
  light: { text: 14.71, textDim: 6.39, accentText: 5.03 },
};

const HUES = ["green", "orange", "blue", "red", "pink", "yellow", "cyan", "group"] as const;

describe.each(MODES)("%s theme", (mode) => {
  const colors = THEMES[mode];

  it.each(Object.entries(ON_SURFACES[mode]))("keeps %s readable on every surface", (token, min) => {
    SURFACES.forEach((surface, i) => {
      expect(ratio(colors[token as Token], colors[surface]), surface).toBeGreaterThanOrEqual(
        min[i],
      );
    });
  });

  it.each(Object.entries(ON_ACCENT_SOFT[mode]))("keeps %s readable on accentSoft", (token, min) => {
    expect(ratio(colors[token as Token], colors.accentSoft)).toBeGreaterThanOrEqual(min);
  });

  it("holds every page and group color to the measured surfaces", () => {
    const measured = SURFACES.map((surface) => colors[surface]);
    for (const token of ["bg", "groupedBg", "card", "sheet"] as const) {
      expect(measured, token).toContain(colors[token]);
    }
  });

  it.each(HUES)("keeps %s readable on its own soft fill", (hue) => {
    expect(ratio(colors[hue], softFill(colors[hue], colors))).toBeGreaterThanOrEqual(
      mode === "dark" ? 5.45 : 4.89,
    );
  });

  it("keeps words with a comment readable", () => {
    for (const fill of [colors.comment, colors.commentLit]) {
      expect(ratio(colors.text, fill), fill).toBeGreaterThanOrEqual(6.5);
    }
    for (const token of ["textDim", "accentText"] as const) {
      expect(ratio(colors[token], colors.comment), token).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps white readable on filled status colors", () => {
    expect(ratio(WHITE, colors.danger)).toBeGreaterThanOrEqual(4.93);
    expect(ratio(WHITE, colors.badge)).toBeGreaterThanOrEqual(4.93);
    expect(ratio(WHITE, colors.success)).toBeGreaterThanOrEqual(5.33);
  });

  it.each(ACCENT_PRESETS)("derives readable colors for the $name accent", ({ hsl }) => {
    const accent = accentTokens(hslToHex(hsl), colors, colors.isDark);
    expect(ratio(accent.onAccent, accent.accent)).toBeGreaterThanOrEqual(4.5);
    for (const bg of [...SURFACES.map((surface) => colors[surface]), accent.accentSoft]) {
      expect(ratio(accent.accentText, bg), bg).toBeGreaterThanOrEqual(mode === "dark" ? 5 : 4.6);
    }
    expect(ratio(colors.text, accent.accentSoft)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(colors.textDim, accent.accentSoft)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([...STATUS_PALETTE, "#000000", "#ffffff", "#ffff00", "#0000ff"])(
    "turns %s from the server into readable text",
    (hex) => {
      const { fg, bg } = readableTint(hex, colors);
      for (const under of [bg, colors.pageBg, colors.surface]) {
        expect(ratio(fg, under), under).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

it("matches the accent colors of the design for every preset", () => {
  const derived = ACCENT_PRESETS.map(({ name, hsl }) => {
    const accent = hslToHex(hsl);
    const { onAccent, accentText } = accentTokens(accent, DARK, true);
    return [name, onAccent, accentText, accentTokens(accent, LIGHT, false).accentText];
  });
  expect(derived).toEqual([
    ["Violet", "#ffffff", "#b1a1ff", "#5f43e6"],
    ["Orange", "#0d111e", "#ff8f57", "#ad3a00"],
    ["Green", "#0d111e", "#2fc496", "#016e4c"],
    ["Pink", "#0d111e", "#fd88ec", "#8e4783"],
    ["Blue", "#0d111e", "#88a9ff", "#355ab8"],
    ["Teal", "#0d111e", "#4abfb4", "#126d64"],
    ["Amber", "#0d111e", "#f5a314", "#845605"],
    ["Red", "#0d111e", "#f58f8f", "#b13232"],
  ]);
});

it("starts from the brand violet", () => {
  expect(hslToHex(DEFAULT_ACCENT_HSL)).toBe(BRAND.violet);
  expect([DARK.accentSoft, LIGHT.accentSoft]).toEqual(["#2e2857", "#eae6ff"]);
});

it("falls back to plain text when the server sends no usable color", () => {
  for (const hex of [undefined, "", "red", "#fff", "rgb(0,0,0)"]) {
    expect(readableTint(hex, THEMES.dark)).toEqual({ fg: DARK.textDim, bg: DARK.surfaceHover });
  }
});
