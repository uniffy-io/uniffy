import { useEffect, useState } from "react";

const BATCH = 5;
const AHEAD = "400px 0px";

/** Marks the scroller that reveals items; a margin around the window stops at any scroller inside it. */
export const REVEAL_ROOT_ATTRIBUTE = "data-reveal-root";

/**
 * How many items of a long list to mount: none until `endRef`, placed after the last mounted item,
 * comes near the viewport, then one more batch each time it does.
 */
export function useRevealedCount(total: number): {
  count: number;
  endRef: (node: HTMLElement | null) => void;
} {
  const [revealed, setRevealed] = useState(0);
  const [end, setEnd] = useState<HTMLElement | null>(null);

  // Observing again after each batch reports a sentinel that is still in view.
  useEffect(() => {
    if (!end) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setRevealed((count) => count + BATCH);
        }
      },
      { root: end.closest(`[${REVEAL_ROOT_ATTRIBUTE}]`), rootMargin: AHEAD },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [end, revealed]);

  return { count: Math.min(revealed, total), endRef: setEnd };
}
