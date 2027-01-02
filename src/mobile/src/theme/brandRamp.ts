// Identity colour rides the Unity Violet -> Belonging Pink axis and nothing
// else (assets/palette.md). Mirrors the web's brandGradients.ts so a type
// is painted the same hue on both clients.
import { mixHex } from "@theme/colorUtils";
import { BRAND } from "@theme/theme";

/** Point on the axis, 0 = Unity Violet, 1 = Belonging Pink. */
export function brandAxisColor(t: number): string {
  return mixHex(BRAND.violet, BRAND.pink, Math.min(1, Math.max(0, t)));
}
