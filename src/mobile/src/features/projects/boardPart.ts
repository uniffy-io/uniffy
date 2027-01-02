// Columns fill in rounds of this many cards, so one long column does not hold up the others.
const ROUND = 8;

type Point = { x: number; y: number };
type Size = { width: number; height: number };
/** A stretch of a page, in its own points. */
type Span = { top: number; bottom: number };

/** `columnWidth` has the gap beside it. The least height counts for a card without a layout. */
export type CardRoom = { columnWidth: number; gap: number; leastHeight: number };

export type BoardPart = {
  /** The scroll position this part belongs to. */
  place: Point;
  /** How many cards and columns are within reach of the screen. */
  rows: number;
  columns: number;
  /** Cards outside of it are empty room. */
  drawn: Span;
};

/** Two screens above the one in sight, and two below. */
function spanAround({ y }: Point, { height }: Size): Span {
  return { top: y - 2 * height, bottom: y + 3 * height };
}

/** What can be in sight until the part follows the scroll again, with a screen more on the way. */
function spanInSight(from: Point, { y }: Point, { height }: Size): Span {
  const isUpwards = y < from.y;
  return {
    top: y - (isUpwards ? 1.5 : 0.5) * height,
    bottom: y + (isUpwards ? 1.5 : 2.5) * height,
  };
}

function reachAt(place: Point, screen: Size, card: CardRoom) {
  const rowHeight = card.leastHeight + card.gap;
  return {
    rows: Math.ceil((place.y + 2.5 * screen.height) / rowHeight / ROUND) * ROUND,
    columns: Math.ceil((place.x + 2 * screen.width) / card.columnWidth),
  };
}

export function partAtStart(screen: Size, card: CardRoom): BoardPart {
  const place = { x: 0, y: 0 };
  return { place, ...reachAt(place, screen, card), drawn: spanAround(place, screen) };
}

/**
 * Follows the scroll in steps of half a screen, so few events change what is drawn, and a finger
 * that rocks back and forth changes nothing. After a jump only the cards in sight are drawn, and
 * `grownPart` adds the others.
 */
export function partAfterScroll(
  was: BoardPart,
  to: Partial<Point>,
  screen: Size,
  card: CardRoom,
): BoardPart {
  const place = { ...was.place, ...to };
  const isClose =
    Math.abs(place.x - was.place.x) < screen.width / 2 &&
    Math.abs(place.y - was.place.y) < screen.height / 2;
  if (isClose) return was;
  const around = spanAround(place, screen);
  const sight = spanInSight(was.place, place, screen);
  const kept = {
    top: Math.max(was.drawn.top, around.top),
    bottom: Math.min(was.drawn.bottom, around.bottom),
  };
  const isJump = kept.top > sight.bottom || kept.bottom < sight.top;
  const drawn = isJump
    ? sight
    : { top: Math.min(kept.top, sight.top), bottom: Math.max(kept.bottom, sight.bottom) };
  return { place, ...reachAt(place, screen, card), drawn };
}

/** One step towards all cards around the screen, or the same object when they are drawn. */
export function grownPart(part: BoardPart, screen: Size): BoardPart {
  const around = spanAround(part.place, screen);
  const { top, bottom } = part.drawn;
  const above = top - around.top;
  const below = around.bottom - bottom;
  if (above <= 0 && below <= 0) return part;
  const step = screen.height / 2;
  const drawn =
    below >= above
      ? { top, bottom: Math.min(around.bottom, bottom + step) }
      : { top: Math.max(around.top, top - step), bottom };
  return { ...part, drawn };
}

/** How many of its cards each column may draw, when the board draws `budget` of them in all. */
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

/** How many rows each group may draw, when the groups stand below each other. */
export function rowsPerGroup(lengths: readonly number[], budget: number): number[] {
  let left = budget;
  return lengths.map((length) => {
    const drawn = Math.min(length, left);
    left -= drawn;
    return drawn;
  });
}

export type Heights = ReadonlyMap<string, number>;

/**
 * The cards of each column that take part in the page. New ones cost the most time, so only `fresh`
 * of them come at once, and the next ones wait for the height of these. They end where the reach of
 * their column ends, while cards with a known height go on and keep the page as long as it was.
 * `share` gives each column its part of the new ones.
 */
export function withFewFresh(
  columns: readonly { ids: readonly string[]; reach: number }[],
  heights: Heights,
  fresh: number,
  share: (lengths: readonly number[], budget: number) => number[],
): string[][] {
  const unknown = columns.map(
    ({ ids, reach }) => ids.slice(0, reach).filter((id) => !heights.has(id)).length,
  );
  const shares = share(unknown, fresh);
  return columns.map(({ ids }, column) => {
    let left = shares[column];
    const end = ids.findIndex((id) => {
      if (heights.has(id)) return false;
      left -= 1;
      return left < 0;
    });
    return ids.slice(0, end < 0 ? undefined : end);
  });
}

/** The height of cards below each other. */
export function heightOfCards(ids: readonly string[], heights: Heights, card: CardRoom): number {
  const cards = ids.reduce((sum, id) => sum + (heights.get(id) ?? card.leastHeight), 0);
  return cards + card.gap * Math.max(0, ids.length - 1);
}

/** A card, or the empty room of cards next to each other that are far from the screen. */
export type ColumnPiece = { index: number } | { key: string; height: number };

/**
 * Cards below each other, with the far ones taken out and nothing moved. A card is drawn until its
 * height is known, since a guess would move all cards below it. `heldId` is in the air and would
 * lose its finger.
 */
export function columnPieces(
  ids: readonly string[],
  heights: Heights,
  card: CardRoom,
  drawn: Span,
  heldId: string | null,
): ColumnPiece[] {
  const pieces: ColumnPiece[] = [];
  let top = 0;
  ids.forEach((id, index) => {
    const known = heights.get(id);
    const bottom = top + (known ?? card.leastHeight);
    const isNear = bottom > drawn.top && top < drawn.bottom;
    const last = pieces.at(-1);
    if (known === undefined || isNear || id === heldId) pieces.push({ index });
    else if (last && "height" in last) last.height += card.gap + known;
    // The room at the top keeps its key, or React would move the cards behind it.
    else pieces.push({ key: index === 0 ? "above" : `room-${id}`, height: known });
    top = bottom + card.gap;
  });
  return pieces;
}

/**
 * The drawn stretch, seen from the first card at `start`. A page can be shorter than the scroll
 * position says, as after a search, until the phone reports the new one.
 */
export function drawnFrom(
  { place, drawn }: BoardPart,
  screen: Size,
  page: { height: number; start: number },
): Span {
  const ahead = Math.max(0, place.y - Math.max(0, page.height - screen.height));
  return { top: drawn.top - ahead - page.start, bottom: drawn.bottom - ahead - page.start };
}
