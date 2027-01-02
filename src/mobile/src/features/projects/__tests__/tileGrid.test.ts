import { describe, expect, it } from "vitest";
import { TILE, areaAround, overlaps, tilesAround } from "@features/projects/tileGrid";

const screen = { width: 411, height: 860 };

describe("tilesAround", () => {
  it("takes the tiles on screen and one more at each side", () => {
    expect(tilesAround({ x: 1000, y: 5000, ...screen, scale: 1 })).toEqual({
      size: TILE,
      left: 2,
      top: 14,
      right: 5,
      bottom: 19,
    });
  });

  it("has no tiles before the start of the canvas", () => {
    expect(tilesAround({ x: -50, y: 0, ...screen, scale: 1 })).toMatchObject({ left: 0, top: 0 });
  });

  it("covers a large canvas with few tiles when zoomed out", () => {
    const scale = 0.15;
    const seen = { width: screen.width / scale, height: screen.height / scale };
    const { size, left, right, top, bottom } = tilesAround({ x: 0, y: 0, ...seen, scale });
    expect(size).toBe(TILE * 4);
    expect((right - left + 1) * (bottom - top + 1)).toBeLessThan(40);
  });

  it("never draws a tile smaller than its place when zoomed in", () => {
    expect(tilesAround({ x: 0, y: 0, ...screen, scale: 2.5 }).size).toBe(TILE);
  });
});

describe("areaAround", () => {
  it("holds all points with the margin", () => {
    expect(areaAround([30, 10], [5, 25], 4)).toEqual({ x: 6, y: 1, width: 28, height: 28 });
  });
});

describe("overlaps", () => {
  it("does not count areas that only touch", () => {
    const tile = { x: 0, y: 0, width: 10, height: 10 };
    expect(overlaps(tile, { x: 9, y: 9, width: 5, height: 5 })).toBe(true);
    expect(overlaps(tile, { x: 10, y: 0, width: 5, height: 5 })).toBe(false);
  });
});
