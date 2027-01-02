import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import {
  columnPieces,
  drawnFrom,
  grownPart,
  partAfterScroll,
  partAtStart,
  withFewFresh,
} from "@features/projects/boardPart";
import type { CardRoom, Heights } from "@features/projects/boardPart";

// Few enough that the page scrolls on while they are drawn.
const CARDS_PER_STEP = 16;
// One render for the cards that were laid out together.
const MEASURE_MS = 50;
// A screen that is never idle still gets the rest.
const LONGEST_REST_MS = 200;

type Share = (lengths: readonly number[], budget: number) => number[];
type Columns = readonly { ids: readonly string[]; reach: number }[];

/**
 * Which cards of a long page are drawn. A card costs time and memory, so one that is far from the
 * screen leaves empty room of its height until the page comes back to it.
 */
export function useNearCards(card: CardRoom, heldId: string | null) {
  const { width, height } = useWindowDimensions();
  const screen = useMemo(() => ({ width, height }), [width, height]);
  const [part, setPart] = useState(() => partAtStart(screen, card));
  const [heights, setHeights] = useState<Heights>(new Map());
  const fillsScreens = 2 * Math.ceil(height / (card.leastHeight + card.gap));
  const fresh = heights.size > 0 ? CARDS_PER_STEP : fillsScreens;

  useEffect(() => {
    if (grownPart(part, screen) === part) return;
    const next = requestIdleCallback(() => setPart((was) => grownPart(was, screen)), {
      timeout: LONGEST_REST_MS,
    });
    return () => cancelIdleCallback(next);
  }, [part, screen]);

  const measured = useRef(new Map<string, number>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    },
    [],
  );
  const measure = useCallback((id: string, cardHeight: number) => {
    if (measured.current.get(id) === cardHeight) return;
    measured.current.set(id, cardHeight);
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      setHeights(new Map(measured.current));
    }, MEASURE_MS);
  }, []);

  return {
    part,
    heights,
    measure,
    /** The cards of each column that take part in the page now. */
    firstCards: (columns: Columns, share: Share) => withFewFresh(columns, heights, fresh, share),
    follow: (to: { x?: number; y?: number }) =>
      setPart((was) => partAfterScroll(was, to, screen, card)),
    /** `start` is the place of the first card on the page. */
    pieces: (ids: readonly string[], page: { height: number; start: number }) =>
      columnPieces(ids, heights, card, drawnFrom(part, screen, page), heldId),
  };
}
