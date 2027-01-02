import { describe, expect, it } from "vitest";
import { cardsPerColumn, reachOf, widerReach } from "@features/projects/boardPart";

describe("cardsPerColumn", () => {
  it("begins with the columns in sight", () => {
    expect(cardsPerColumn([40, 40, 40], 16)).toEqual([8, 8, 0]);
    expect(cardsPerColumn([40, 40, 40], 40)).toEqual([16, 16, 8]);
  });

  it("gives the room of a short column to the others", () => {
    expect(cardsPerColumn([2, 0, 40], 16)).toEqual([2, 0, 14]);
  });

  it("draws every card in the end", () => {
    expect(cardsPerColumn([3, 20, 0, 9], 32)).toEqual([3, 20, 0, 9]);
    expect(cardsPerColumn([3, 20, 0, 9], 500)).toEqual([3, 20, 0, 9]);
    expect(cardsPerColumn([], 10)).toEqual([]);
  });
});

describe("reach of a board", () => {
  const card = { width: 300, leastHeight: 76 };

  it("covers what is scrolled to, in steps of rows", () => {
    expect(reachOf({ x: 800, y: 1600 }, card)).toEqual({ rows: 24, columns: 3 });
    expect(reachOf({ x: 800, y: 1700 }, card)).toEqual({ rows: 24, columns: 3 });
    expect(reachOf({ x: 901, y: 1900 }, card)).toEqual({ rows: 32, columns: 4 });
  });

  it("only grows, and stays the same object otherwise", () => {
    const was = { rows: 24, columns: 3 };
    expect(widerReach(was, { rows: 16, columns: 3 })).toBe(was);
    expect(widerReach(was, { rows: 16, columns: 5 })).toEqual({ rows: 24, columns: 5 });
  });
});
