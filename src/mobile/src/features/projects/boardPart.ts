// Columns fill in rounds of this many cards, so one long column does not hold up the others.
const ROUND = 8;

/** How many cards of each column are within reach of the screen. */
export type BoardReach = { rows: number; columns: number };

/** Reach of a board that is scrolled so far. Both grow in steps, so few scroll events change them. */
export function reachOf(
  end: { x: number; y: number },
  card: { width: number; leastHeight: number },
): BoardReach {
  return {
    rows: Math.ceil(end.y / card.leastHeight / ROUND) * ROUND,
    columns: Math.ceil(end.x / card.width),
  };
}

/** What was drawn once stays, so a reach never shrinks. Gives the same object when nothing grew. */
export function widerReach(was: BoardReach, now: BoardReach): BoardReach {
  if (now.rows <= was.rows && now.columns <= was.columns) return was;
  return { rows: Math.max(was.rows, now.rows), columns: Math.max(was.columns, now.columns) };
}

/** How many cards each column may draw, when the board draws `budget` cards in all. */
export function cardsPerColumn(lengths: readonly number[], budget: number): number[] {
  const drawn = lengths.map(() => 0);
  let left = Math.min(
    budget,
    lengths.reduce((sum, length) => sum + length, 0),
  );
  for (let round = 0; left > 0; round += 1) {
    lengths.forEach((length, column) => {
      // The first two columns are in sight, and each one after them begins a round later.
      if (column > round + 1) return;
      const more = Math.min(ROUND, length - drawn[column], left);
      drawn[column] += more;
      left -= more;
    });
  }
  return drawn;
}
