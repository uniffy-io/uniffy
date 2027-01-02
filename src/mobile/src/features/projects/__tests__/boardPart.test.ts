import { describe, expect, it } from "vitest";
import {
  cardsPerColumn,
  columnPieces,
  drawnFrom,
  grownPart,
  heightOfCards,
  partAfterScroll,
  partAtStart,
  rowsPerGroup,
  withFewFresh,
} from "@features/projects/boardPart";
import type { BoardPart, ColumnPiece, Heights } from "@features/projects/boardPart";

const SCREEN = { width: 400, height: 800 };
const CARD = { columnWidth: 310, gap: 10, leastHeight: 60 };

/** The part after the board rested there. */
function partAt(y: number): BoardPart {
  let part = partAfterScroll(partAtStart(SCREEN, CARD), { y }, SCREEN, CARD);
  while (grownPart(part, SCREEN) !== part) part = grownPart(part, SCREEN);
  return part;
}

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

describe("rowsPerGroup", () => {
  it("fills one group after the other", () => {
    expect(rowsPerGroup([5, 0, 20, 7], 12)).toEqual([5, 0, 7, 0]);
    expect(rowsPerGroup([5, 0, 20, 7], 100)).toEqual([5, 0, 20, 7]);
  });
});

describe("cards that were never laid out", () => {
  const ids = (name: string, count: number) => Array.from({ length: count }, (_, i) => name + i);
  const known = (...names: string[]) => new Map(names.map((name) => [name, 80]));
  const lengths = (columns: string[][]) => columns.map((column) => column.length);

  it("come a few at a time, up to the reach of their column", () => {
    const columns = [
      { ids: ids("a", 40), reach: 16 },
      { ids: ids("b", 40), reach: 16 },
      { ids: ids("c", 40), reach: 0 },
    ];
    const next = (heights: Heights) => lengths(withFewFresh(columns, heights, 16, cardsPerColumn));
    expect(next(new Map())).toEqual([8, 8, 0]);
    expect(next(known(...ids("a", 8), ...ids("b", 8)))).toEqual([16, 16, 0]);
    expect(next(known(...ids("a", 16), ...ids("b", 16)))).toEqual([16, 16, 0]);
  });

  it("do not hold up the known ones, which keep the page long", () => {
    const columns = [
      { ids: ["x", ...ids("a", 30), "y"], reach: 8 },
      { ids: ids("b", 4), reach: 4 },
    ];
    const heights = known(...ids("a", 30));
    expect(lengths(withFewFresh(columns, heights, 1, rowsPerGroup))).toEqual([31, 0]);
    expect(lengths(withFewFresh(columns, heights, 9, rowsPerGroup))).toEqual([31, 4]);
  });
});

describe("the part of a board that is drawn", () => {
  const start = partAtStart(SCREEN, CARD);

  it("follows in steps, and stays the same object otherwise", () => {
    expect(start).toMatchObject({ rows: 32, columns: 3, drawn: { top: -1600, bottom: 2400 } });
    expect(partAfterScroll(start, { y: 399 }, SCREEN, CARD)).toBe(start);
    const lower = partAfterScroll(start, { y: 400 }, SCREEN, CARD);
    expect(lower).toMatchObject({ place: { x: 0, y: 400 }, rows: 40, columns: 3 });
    expect(partAfterScroll(lower, { y: 100 }, SCREEN, CARD)).toBe(lower);
    expect(partAfterScroll(lower, { x: 310 }, SCREEN, CARD)).toMatchObject({
      place: { x: 310, y: 400 },
      columns: 4,
    });
  });

  it("draws what is in sight at once, and the rest in steps", () => {
    const far = partAfterScroll(start, { y: 9000 }, SCREEN, CARD);
    expect(far.drawn).toEqual({ top: 8600, bottom: 11_000 });
    let part = far;
    for (let steps = 0; steps < 4; steps += 1) {
      const next = grownPart(part, SCREEN);
      const more = next.drawn.bottom - next.drawn.top - (part.drawn.bottom - part.drawn.top);
      expect(more).toBe(SCREEN.height / 2);
      part = next;
    }
    expect(part.drawn).toEqual({ top: 7400, bottom: 11_400 });
    expect(grownPart(part, SCREEN)).toBe(part);
    const back = partAfterScroll(part, { y: 2000 }, SCREEN, CARD);
    expect(back.drawn).toEqual({ top: 800, bottom: 3200 });
  });

  it("takes away only what is far, when it goes on a little", () => {
    const next = partAfterScroll(start, { y: 500 }, SCREEN, CARD);
    expect(next.drawn).toEqual({ top: -1100, bottom: 2500 });
  });

  it("always has what is in sight", () => {
    let part = start;
    for (const y of [300, 1500, 1600, 7000, 6500, 200, 0, 3000, 2590]) {
      part = partAfterScroll(part, { y }, SCREEN, CARD);
      expect(part.drawn.top).toBeLessThanOrEqual(y);
      expect(part.drawn.bottom).toBeGreaterThanOrEqual(y + SCREEN.height);
    }
  });
});

describe("pieces of a column", () => {
  const ids = Array.from({ length: 200 }, (_, i) => `t${i}`);
  const heightOf = (i: number) => 80 + (i % 3) * 20;
  const heights = new Map(ids.map((id, i) => [id, heightOf(i)]));
  const whole = heightOfCards(ids, heights, CARD);

  const heightOfPieces = (pieces: readonly ColumnPiece[]) =>
    pieces.reduce(
      (sum, piece) => sum + ("height" in piece ? piece.height : heightOf(piece.index)),
      CARD.gap * (pieces.length - 1),
    );
  const cardsIn = (pieces: readonly ColumnPiece[]) =>
    pieces.flatMap((piece) => ("index" in piece ? [piece.index] : []));
  /** Where each card stands that is drawn. */
  const placesIn = (pieces: readonly ColumnPiece[]) => {
    const places = new Map<number, number>();
    let top = 0;
    for (const piece of pieces) {
      if ("index" in piece) places.set(piece.index, top);
      top += ("height" in piece ? piece.height : heightOf(piece.index)) + CARD.gap;
    }
    return places;
  };
  const piecesAt = (y: number, known = heights, held: string | null = null) =>
    columnPieces(ids, known, CARD, drawnFrom(partAt(y), SCREEN, { height: whole, start: 0 }), held);

  it("keeps its height and the place of each card, wherever the board stands", () => {
    const places = placesIn(ids.map((_, index) => ({ index })));
    for (const y of [0, 900, 5000, 11_111, whole - SCREEN.height]) {
      const pieces = piecesAt(y);
      expect(heightOfPieces(pieces)).toBe(whole);
      expect(cardsIn(pieces).length).toBeLessThan(50);
      for (const [index, top] of placesIn(pieces)) expect(top).toBe(places.get(index));
      for (const [index, top] of places) {
        const isInSight = top + heightOf(index) > y && top < y + SCREEN.height;
        if (isInSight) expect(cardsIn(pieces)).toContain(index);
      }
    }
  });

  it("draws a card until its height is known", () => {
    const known = new Map([...heights].filter(([id]) => id !== "t3" && id !== "t4"));
    expect(cardsIn(piecesAt(9000, known)).slice(0, 2)).toEqual([3, 4]);
    expect(cardsIn(piecesAt(9000, new Map()))).toHaveLength(ids.length);
  });

  it("keeps the card that is in the air, with the room around it", () => {
    const pieces = piecesAt(9000, heights, "t1");
    expect(pieces.slice(0, 3)).toEqual([
      { key: "above", height: 80 },
      { index: 1 },
      { key: "room-t2", height: expect.any(Number) },
    ]);
    expect(heightOfPieces(pieces)).toBe(whole);
  });

  it("is one room in a column that ends far above", () => {
    const few = ids.slice(0, 5);
    const drawn = drawnFrom(partAt(9000), SCREEN, { height: whole, start: 0 });
    expect(columnPieces(few, heights, CARD, drawn, null)).toEqual([
      { key: "above", height: heightOfCards(few, heights, CARD) },
    ]);
  });

  it("counts from the first card of a group", () => {
    const drawn = drawnFrom(partAt(9000), SCREEN, { height: 2 * whole, start: 9000 });
    expect(cardsIn(columnPieces(ids, heights, CARD, drawn, null))[0]).toBe(0);
  });

  it("shows the end of a page that got shorter than its scroll position", () => {
    const few = ids.slice(0, 5);
    const height = heightOfCards(few, heights, CARD);
    const drawn = drawnFrom(partAt(9000), SCREEN, { height, start: 0 });
    expect(cardsIn(columnPieces(few, heights, CARD, drawn, null))).toEqual([0, 1, 2, 3, 4]);
  });
});
