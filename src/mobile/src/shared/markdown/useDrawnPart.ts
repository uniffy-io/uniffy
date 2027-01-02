import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dimensions } from "react-native";
import { createMarkdownReader } from "@shared/markdown/parseMarkdown";
import type { LineBreaks } from "@shared/markdown/parseMarkdown";
import { textsInAll } from "@shared/markdown/textsIn";

// One line with the space above it. More texts than this never fit on a screen.
const LEAST_HEIGHT = 32;
// Few enough that the page scrolls on meanwhile. Each step also looks at all that is drawn already,
// so later ones take more.
const LEAST_PER_STEP = 8;
const MOST_PER_STEP = 24;
const nextLimit = (drawn: number) =>
  drawn + Math.min(MOST_PER_STEP, Math.max(LEAST_PER_STEP, Math.round(drawn / 6)));
// A page that is never idle still gets its text.
const LONGEST_REST_MS = 200;

/**
 * The part of a text that is drawn. A long one begins with what fills the screen. The rest follows
 * in steps while the app is idle, so the page can be read and scrolled at once. Without `onWhole`
 * all of it is drawn together.
 */
export function useDrawnPart(text: string, lineBreaks: LineBreaks, onWhole?: () => void) {
  const [limit, setLimit] = useState(() =>
    onWhole ? Math.ceil(Dimensions.get("window").height / LEAST_HEIGHT) : Infinity,
  );
  const read = useMemo(() => createMarkdownReader(text, lineBreaks), [text, lineBreaks]);
  const { blocks, isWhole } = useMemo(() => {
    const part = read(limit);
    return { ...part, isWhole: part.isWhole && textsInAll(part.blocks) <= limit };
  }, [read, limit]);

  // What others add from now on shows at once.
  if (isWhole && limit < Infinity) setLimit(Infinity);

  useLayoutEffect(() => {
    if (isWhole) onWhole?.();
  }, [isWhole, onWhole]);
  useEffect(() => {
    if (isWhole) return;
    const step = requestIdleCallback(() => setLimit(nextLimit), {
      timeout: LONGEST_REST_MS,
    });
    return () => cancelIdleCallback(step);
  }, [isWhole, limit]);

  const waiting = useRef<(() => void)[]>([]);
  const isDone = useRef(isWhole);
  // The effects of the blocks have run by now, so what a jump looks for is known.
  useEffect(() => {
    isDone.current = isWhole;
    if (isWhole) for (const then of waiting.current.splice(0)) then();
  }, [isWhole]);
  /** For a jump to a place that is not there yet. Does nothing once the whole text is drawn. */
  const drawAll = useCallback((then?: () => void) => {
    if (isDone.current) return;
    if (then) waiting.current.push(then);
    setLimit(Infinity);
  }, []);

  return { blocks, limit, isWhole, drawAll };
}
