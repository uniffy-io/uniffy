export interface RowWindow {
  /** First mounted row. */
  start: number;
  /** One past the last mounted row. */
  end: number;
}

const OVERSCAN_ROWS = 6;
const STEP_ROWS = 4;

/**
 * The fixed height rows to mount for a scroll position. Both edges move in steps, so most scroll
 * events keep the window and cost no render.
 */
export function rowWindowAt(scrollTop: number, viewportHeight: number, rowHeight: number) {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight) - OVERSCAN_ROWS;
  const last = Math.ceil((Math.max(0, scrollTop) + viewportHeight) / rowHeight) + OVERSCAN_ROWS;
  return {
    start: Math.max(0, Math.floor(first / STEP_ROWS) * STEP_ROWS),
    end: Math.ceil(last / STEP_ROWS) * STEP_ROWS,
  } satisfies RowWindow;
}

/** A list that shrank keeps its last rows mounted until the browser clamps the scroll position. */
export function clampRowWindow({ start, end }: RowWindow, rowCount: number): RowWindow {
  if (end <= rowCount) return { start, end };
  return { start: Math.min(start, Math.max(0, rowCount - (end - start))), end: rowCount };
}
