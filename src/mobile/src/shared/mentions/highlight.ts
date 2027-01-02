import type { ShownText } from "@shared/mentions/shownText";
import { isHexColor, withAlpha } from "@theme/colorUtils";

const COLOR = "#f87171";
const RAW = `<mark data-color="${COLOR}" style="background-color: rgba(248,113,113,0.35)">`;

/** Marks around a highlight as the web editor writes them, in the color it starts with. */
export const HIGHLIGHT_OPEN: ShownText = {
  text: "<mark>",
  pieces: [{ start: 0, end: 6, raw: RAW, kind: "mark" }],
};
export const HIGHLIGHT_CLOSE = "</mark>";

/** The color in the source of an opening mark. */
export function highlightColor(openMark = RAW): string {
  const color = /data-color="([^"]+)"/.exec(openMark)?.[1];
  return isHexColor(color) ? color : COLOR;
}

/** As strong as on the web, and words in any color stay readable on it. */
export function highlightFill(color: string): string {
  return withAlpha(color, 0.35);
}
