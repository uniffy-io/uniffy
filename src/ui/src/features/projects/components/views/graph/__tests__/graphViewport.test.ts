import { describe, expect, it } from "vitest";
import {
  boundsOverlap,
  visibleBounds,
} from "@/features/projects/components/views/graph/graphViewport";

const VIEWPORT = { width: 1000, height: 600 };
const CANVAS = { width: 9000, height: 5000 };

describe("visibleBounds", () => {
  it("covers what the pan and zoom show, inside the canvas", () => {
    const bounds = visibleBounds({ scale: 0.5, offsetX: -1000, offsetY: 90 }, VIEWPORT, CANVAS);
    expect(bounds).toEqual({ left: 2000, top: 0, right: 4000, bottom: 1200 });
  });

  it("keeps the same bounds through a small pan", () => {
    const at = (offsetX: number) =>
      visibleBounds({ scale: 1, offsetX, offsetY: 0 }, VIEWPORT, CANVAS);
    expect(at(-450)).toEqual(at(-470));
    expect(at(-450)).not.toEqual(at(-900));
  });

  it("is the whole canvas when all of it is on screen", () => {
    const bounds = visibleBounds({ scale: 0.1, offsetX: 20, offsetY: 20 }, VIEWPORT, CANVAS);
    expect(bounds).toEqual({ left: 0, top: 0, right: 9000, bottom: 5000 });
  });
});

it("finds overlap only where two areas share space", () => {
  const box = { left: 0, top: 0, right: 10, bottom: 10 };
  expect(boundsOverlap(box, { left: 9, top: 9, right: 20, bottom: 20 })).toBe(true);
  expect(boundsOverlap(box, { left: 10, top: 0, right: 20, bottom: 10 })).toBe(false);
});
