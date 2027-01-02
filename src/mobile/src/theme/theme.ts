import { accentTokens } from "@theme/contrast";

// Brand palette from assets/palette.md (2026 brand book).
export const BRAND = {
  violet: "#694aff",
  orange: "#ff5500",
  green: "#01b77f",
  pink: "#fd7eea",
  logoOrange: "#fb6127",
  midnight: "#0d111e",
  white: "#eeeeee",
} as const;

export type DomainKey = "notes" | "files" | "chat" | "calendar" | "projects" | "agents";

export type ThemeColors = {
  pageBg: string;
  bg: string;
  /** Page of settings and forms, where groups sit in `card`. */
  groupedBg: string;
  /** Cards and fields on a plain page. */
  surface: string;
  /** Groups on a grouped page. */
  card: string;
  sheet: string;
  /** Pressed rows, chips, menus and fields inside a sheet. */
  surfaceHover: string;
  surfaceHigh: string;
  /** Separators. Never the only edge of a control, that is `outline`. */
  border: string;
  outline: string;
  text: string;
  textBright: string;
  textDim: string;
  /** Placeholders and disabled labels only, never information and never on `surfaceHigh`. */
  textFaint: string;
  /** Fills only: buttons, switches, progress. Text and icons take `accentText`. */
  accent: string;
  /** Text and icons on an `accent` fill. */
  onAccent: string;
  accentText: string;
  accentSoft: string;
  green: string;
  orange: string;
  blue: string;
  red: string;
  pink: string;
  yellow: string;
  cyan: string;
  /** Under words with a comment, and under those a reader was led to. */
  comment: string;
  commentLit: string;
  /** Groups, wherever they sit beside people (pickers, share rows, avatars). */
  group: string;
  /** Fills under white text, the same in both themes. */
  danger: string;
  badge: string;
  success: string;
};

// Exact HSL of BRAND.violet #694aff.
export const DEFAULT_ACCENT_HSL = "250.3 100% 64.5%";

// Accent choices offered in Appearance. Stored values outside this list are
// ignored at load time so accents from retired palettes cannot pin a stale
// color on the device or profile.
export const ACCENT_PRESETS: { name: string; hsl: string }[] = [
  { name: "Violet", hsl: DEFAULT_ACCENT_HSL },
  { name: "Orange", hsl: "20 100% 50%" },
  { name: "Green", hsl: "161.5 98.9% 36.1%" },
  { name: "Pink", hsl: "309 96.9% 74.3%" },
  { name: "Blue", hsl: "223.1 100% 64.5%" },
  { name: "Teal", hsl: "174 72% 40%" },
  { name: "Amber", hsl: "38 92% 50%" },
  { name: "Red", hsl: "0 84.2% 60.2%" },
];

const STATUS_FILLS = { danger: "#d13438", badge: "#d13438", success: "#107a55" };

const DARK_BASE = {
  pageBg: "#0d0e11",
  bg: "#0d0e11",
  groupedBg: "#0d0e11",
  surface: "#1c1d22",
  card: "#1c1d22",
  sheet: "#1c1d22",
  surfaceHover: "#292a31",
  surfaceHigh: "#373942",
  border: "#3a3c45",
  outline: "#8a8d9b",
  text: "#f4f4f7",
  textBright: "#f4f4f7",
  textDim: "#b9bbc6",
  textFaint: "#9698a5",
  green: "#3ddc97",
  orange: "#ff9f5a",
  blue: "#7fb0ff",
  red: "#ff8a85",
  pink: "#ff9df0",
  yellow: "#f7c948",
  cyan: "#5fd4e6",
  group: "#b79bff",
  comment: "#3f3515",
  commentLit: "#66551c",
  ...STATUS_FILLS,
};

const LIGHT_BASE = {
  pageBg: "#ffffff",
  bg: "#ffffff",
  groupedBg: "#f1f1f5",
  surface: "#f1f1f5",
  card: "#ffffff",
  sheet: "#ffffff",
  surfaceHover: "#e8e8ee",
  surfaceHigh: "#dedfe6",
  border: "#d3d4dc",
  outline: "#7a7d8a",
  text: "#16171c",
  textBright: "#16171c",
  textDim: "#4f525e",
  textFaint: "#676a77",
  green: "#006b49",
  orange: "#9a3d00",
  blue: "#1f4fc4",
  red: "#b3201c",
  pink: "#9c1f88",
  yellow: "#7a5200",
  cyan: "#005f70",
  group: "#5b34d6",
  comment: "#ffefb5",
  commentLit: "#ffdd70",
  ...STATUS_FILLS,
};

export const DARK: ThemeColors = { ...DARK_BASE, ...accentTokens(BRAND.violet, DARK_BASE, true) };

export const LIGHT: ThemeColors = {
  ...LIGHT_BASE,
  ...accentTokens(BRAND.violet, LIGHT_BASE, false),
};

export const FILE_COLORS: Record<string, string> = {
  pdf: "#FA5252",
  pptx: "#ff8033",
  png: "#d63bbd",
  jpg: "#d63bbd",
  xlsx: "#01b77f",
  mp4: "#22B8CF",
  zip: "#808aa8",
  fig: "#694aff",
  doc: "#4a7dff",
  docx: "#4a7dff",
  default: "#808aa8",
};

/**
 * Swatches offered when naming a board column. Deliberately matches the web
 * status palette so the same status reads the same colour on both clients.
 */
export const STATUS_PALETTE = [
  "#6b7280",
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#14b8a6",
];
