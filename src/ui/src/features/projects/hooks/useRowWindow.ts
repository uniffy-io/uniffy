import { useEffect, useMemo, useState } from "react";
import { clampRowWindow, rowWindowAt, type RowWindow } from "@/features/projects/utils/rowWindow";

const FIRST_PAINT_HEIGHT = 900;

/** Rows of a fixed height list that sit in or near the scroller's viewport. */
export function useRowWindow(
  scroller: HTMLElement | null,
  rowCount: number,
  rowHeight: number,
): RowWindow {
  const [mounted, setMounted] = useState(() => rowWindowAt(0, FIRST_PAINT_HEIGHT, rowHeight));

  useEffect(() => {
    if (!scroller) return;
    const update = () => {
      const next = rowWindowAt(scroller.scrollTop, scroller.clientHeight, rowHeight);
      setMounted((previous) =>
        previous.start === next.start && previous.end === next.end ? previous : next,
      );
    };
    // The observer reports once on observe, which covers the first measurement.
    const observer = new ResizeObserver(update);
    observer.observe(scroller);
    scroller.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", update);
    };
  }, [scroller, rowHeight]);

  return useMemo(() => clampRowWindow(mounted, rowCount), [mounted, rowCount]);
}
