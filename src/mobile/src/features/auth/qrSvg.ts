/**
 * The QR code the server draws, ready for any size. It comes with a width and a height only, and
 * without a view box a smaller frame cuts it instead of scaling it.
 */
export function decodeQrSvg(base64: string): string | null {
  let svg: string;
  try {
    // The drawing is plain ASCII, so the bytes are the text.
    svg = atob(base64);
  } catch {
    return null;
  }
  const tag = /<svg\b[^>]*>/.exec(svg)?.[0];
  if (!tag || tag.includes("viewBox=")) return svg;
  const width = /\swidth="(\d+)/.exec(tag)?.[1];
  const height = /\sheight="(\d+)/.exec(tag)?.[1];
  if (!width || !height) return svg;
  return svg.replace("<svg", `<svg viewBox="0 0 ${width} ${height}"`);
}
