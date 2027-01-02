import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { LONG_TEXT, type Span } from "@shared/editor/looks";
import { createTakenText } from "@shared/editor/takenText";
import type { ShownText } from "@shared/mentions/shownText";

const PAUSE_MS = 500;

/**
 * Whether the looks of a long text wait for a pause in typing. Android shows each key by itself,
 * and for new looks it takes the whole text anew, which holds up the next key.
 */
export function useLateLooks(
  shown: ShownText,
  spans: readonly Span[],
  turn: number,
): {
  isLate: boolean;
  /** A key came, and the input shows this text. Null when it has to be told. */
  typed: (now: ShownText | null, pressedAt: number) => void;
} {
  const [inInput, setInInput] = useState<ShownText | null>(null);
  const [taken] = useState(createTakenText);
  const isLate = inInput === shown;
  useEffect(() => {
    if (!inInput) return;
    const timer = setTimeout(() => setInInput(null), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [inInput]);

  useLayoutEffect(() => {
    if (!isLate) taken.given();
  }, [isLate, spans, turn, taken]);

  useEffect(() => taken.forget, [taken]);

  const typed = useCallback(
    (now: ShownText | null, pressedAt: number) => {
      if (!now) taken.forget();
      const canWait = taken.isTakenBy(pressedAt) && now !== null && now.text.length > LONG_TEXT;
      setInInput(canWait ? now : null);
    },
    [taken],
  );
  return { isLate, typed };
}
