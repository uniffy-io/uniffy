export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ViewTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

interface Size {
  width: number;
  height: number;
}

const CELL = 400;

/**
 * The part of the canvas on screen, grown outward to whole cells and cut to the canvas, so small
 * pans and any zoom that shows the whole graph keep the same bounds.
 */
export function visibleBounds(transform: ViewTransform, viewport: Size, canvas: Size): Bounds {
  const { scale, offsetX, offsetY } = transform;
  const down = (value: number) => Math.max(0, Math.floor(value / CELL) * CELL);
  const up = (value: number, max: number) => Math.min(max, Math.ceil(value / CELL) * CELL);
  return {
    left: down(-offsetX / scale),
    top: down(-offsetY / scale),
    right: up((viewport.width - offsetX) / scale, canvas.width),
    bottom: up((viewport.height - offsetY) / scale, canvas.height),
  };
}

export function boundsOverlap(a: Bounds, b: Bounds): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
