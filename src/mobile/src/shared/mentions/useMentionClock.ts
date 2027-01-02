import { useEffect, useState } from "react";
import { nextMentionChange } from "@shared/mentions/mentionFacts";
import type { MentionState } from "@shared/mentions/mentionState";

// A timer cannot wait longer than about 24 days. Nobody looks at one page for a day.
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;

/** The time the facts of an event are told for. It moves on when the event starts and ends. */
export function useMentionClock(urn: string, state: MentionState | undefined): number {
  const [now, setNow] = useState(Date.now);
  const next = nextMentionChange(urn, state, now);
  useEffect(() => {
    if (next === null) return;
    const wait = Math.max(0, next - Date.now());
    if (wait > LONGEST_WAIT_MS) return;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [next]);
  return now;
}
