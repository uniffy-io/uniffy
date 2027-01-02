export type Rect = { x: number; y: number; width: number; height: number };

/** The part of a canvas that is on screen, and the scale it is shown in. */
export type SeenPart = Rect & { scale: number };

/** Side of a tile as it is drawn. Its bitmap stays small on the sharpest screen. */
export const TILE = 320;

export type TileRange = {
  /** Side of a tile on the canvas. */
  size: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

/** The tiles on screen and one more at each side. Zoomed out, a tile covers more with the same pixels. */
export function tilesAround({ x, y, width, height, scale }: SeenPart): TileRange {
  "worklet";
  const size = TILE * 2 ** Math.max(0, Math.floor(-Math.log2(scale)));
  return {
    size,
    left: Math.max(0, Math.floor(x / size) - 1),
    top: Math.max(0, Math.floor(y / size) - 1),
    right: Math.floor((x + width) / size) + 1,
    bottom: Math.floor((y + height) / size) + 1,
  };
}

export function isSameRange(a: TileRange, b: TileRange): boolean {
  "worklet";
  return (
    a.size === b.size &&
    a.left === b.left &&
    a.top === b.top &&
    a.right === b.right &&
    a.bottom === b.bottom
  );
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** The area around some points, `margin` wider at each side. */
export function areaAround(xs: readonly number[], ys: readonly number[], margin: number): Rect {
  const x = Math.min(...xs) - margin;
  const y = Math.min(...ys) - margin;
  return {
    x,
    y,
    width: Math.max(...xs) + margin - x,
    height: Math.max(...ys) + margin - y,
  };
}
