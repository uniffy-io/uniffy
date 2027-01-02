type Rgb = [number, number, number];

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** True for the "#rrggbb" form the helpers here parse. A color from the server arrives unchecked. */
export function isHexColor(value: string | undefined): value is string {
  return !!value && HEX_COLOR.test(value);
}

export function hexToRgb(hex: string): Rgb {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbToHex(rgb: Rgb): string {
  return `#${rgb
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function mixHex(from: string, to: string, t: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  return rgbToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

/** A "#rrggbb" color at an alpha. Anything else paints nothing. */
export function withAlpha(hex: string, alpha: number): string {
  if (!isHexColor(hex)) return "transparent";
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Reads an accent preset, stored in the space separated form "250.3 100% 64.5%". */
export function hslToHex(hsl: string): string {
  const [h, s, l] = hsl.split(" ").map(parseFloat);
  const lightness = l / 100;
  const amplitude = (s / 100) * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + h / 30) % 12;
    return 255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return rgbToHex([channel(0), channel(8), channel(4)]);
}
