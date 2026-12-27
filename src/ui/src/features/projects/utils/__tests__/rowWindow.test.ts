import { describe, expect, it } from "vitest";
import { clampRowWindow, rowWindowAt } from "@/features/projects/utils/rowWindow";

const ROW = 44;

describe("rowWindowAt", () => {
  it("covers the viewport with rows to spare on both sides at any scroll position", () => {
    for (const scrollTop of [0, 1, 43, 44, 500, 4321, 52_000]) {
      const { start, end } = rowWindowAt(scrollTop, 700, ROW);
      const first = Math.floor(scrollTop / ROW);
      const last = Math.ceil((scrollTop + 700) / ROW);
      expect(start).toBeLessThanOrEqual(Math.max(0, first - 6));
      expect(end).toBeGreaterThanOrEqual(last + 6);
      expect(end - start).toBeLessThan(40);
    }
  });

  it("keeps the same window through a small scroll", () => {
    expect(rowWindowAt(20 * ROW + 10, 700, ROW)).toEqual(rowWindowAt(20 * ROW + 30, 700, ROW));
  });

  it("treats an overscrolled position as the top", () => {
    expect(rowWindowAt(-80, 700, ROW)).toEqual(rowWindowAt(0, 700, ROW));
  });
});

describe("clampRowWindow", () => {
  it("ends at the last row", () => {
    expect(clampRowWindow({ start: 0, end: 32 }, 10)).toEqual({ start: 0, end: 10 });
    expect(clampRowWindow({ start: 0, end: 32 }, 0)).toEqual({ start: 0, end: 0 });
  });

  it("shows the last rows of a list that shrank above the window", () => {
    expect(clampRowWindow({ start: 200, end: 232 }, 50)).toEqual({ start: 18, end: 50 });
  });
});
