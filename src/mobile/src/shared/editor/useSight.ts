import { useCallback, useEffect, useRef } from "react";

const PAUSE_MS = 120;

/**
 * Tells what stands in the middle of a page while a person scrolls. A text that flies by is not
 * read, so this waits until it is slower.
 */
export function useSight(onSight: (middle: number) => void): (y: number, height: number) => void {
  const page = useRef({ y: 0, height: 0, seen: 0 });
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const onSightRef = useRef(onSight);
  useEffect(() => {
    onSightRef.current = onSight;
  });
  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  return useCallback((y: number, height: number) => {
    page.current.y = y;
    page.current.height = height;
    if (timer.current) return;
    page.current.seen = y;
    timer.current = setInterval(() => {
      const { y: now, height: size, seen } = page.current;
      page.current.seen = now;
      if (Math.abs(now - seen) > size / 2) return;
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      onSightRef.current(now + size / 2);
    }, PAUSE_MS);
  }, []);
}
