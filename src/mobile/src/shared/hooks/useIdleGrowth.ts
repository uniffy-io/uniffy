import { useEffect, useState } from "react";

// A screen that is never idle still gets the rest.
const LONGEST_REST_MS = 200;

/**
 * A number that grows from `first` to at least `total` while the app is idle. A screen with many
 * parts draws that many of them, so the first ones are there at once.
 */
export function useIdleGrowth(total: number, first: number, step: number): number {
  const [count, setCount] = useState(first);
  const isDone = count >= total;
  useEffect(() => {
    if (isDone) return;
    const next = requestIdleCallback(() => setCount((now) => now + step), {
      timeout: LONGEST_REST_MS,
    });
    return () => cancelIdleCallback(next);
  }, [count, isDone, step]);
  return count;
}
