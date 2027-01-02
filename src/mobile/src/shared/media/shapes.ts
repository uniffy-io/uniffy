export const PHOTO_RATIO = 3 / 2;
export const VIDEO_RATIO = 16 / 9;

export type Size = { width?: number; height?: number };

/** Width by height. Something without a measured size falls back to its usual shape. */
export function ratioOf(size: Size | undefined, fallback: number): number {
  return size?.width && size.height ? size.width / size.height : fallback;
}

// A person sets the size of a picture on the page of the web app, which is about this wide.
const WEB_PAGE_WIDTH = 720;
const SMALLEST_SHARE = 0.2;

/** Part of the column a picture takes, out of the size a person gave it. */
export function pictureShare(scale: number | undefined, width: number | undefined): number {
  if (scale === undefined) return 1;
  const share = width ? (width * scale) / WEB_PAGE_WIDTH : scale;
  return Math.min(1, Math.max(SMALLEST_SHARE, share));
}

/** Widest a thing of this shape may be, so its whole height fits on the screen. */
export function widthForHeight(ratio: number, maxHeight: number): number {
  return Math.round(ratio * maxHeight);
}

export type Place = { top: number; bottom: number };

// Loads before it comes into sight, and leaves much later, so a small move back costs nothing.
const LOADS_WITHIN = 1;
const LEAVES_BEYOND = 2.5;

/** Whether something is close enough to the screen to hold its picture in memory. */
export function isNear({ top, bottom }: Place, screen: number, was: boolean): boolean {
  const room = screen * (was ? LEAVES_BEYOND : LOADS_WITHIN);
  return bottom > -room && top < screen + room;
}
