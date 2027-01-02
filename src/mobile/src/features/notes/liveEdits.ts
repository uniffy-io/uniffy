import { useEffect, useState, useSyncExternalStore } from "react";
import type { DocSession } from "@shared/realtime/docSession";

/** The age of a note is told in minutes, so an edit this soon after another one changes nothing. */
const SAME_AGE_SECONDS = 20;
const MINUTE_MS = 60_000;

const editedAt = new Map<string, number>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Notes when the text of a live note changes. What its first sync brings is older. */
export function useLiveEdits(
  noteId: string | undefined,
  session: DocSession | null,
  live: boolean,
) {
  useEffect(() => {
    if (!noteId || !session || !live) return;
    const text = session.ydoc.getText("markdown");
    const edited = () => {
      const now = Math.floor(Date.now() / 1000);
      if (now - (editedAt.get(noteId) ?? 0) < SAME_AGE_SECONDS) return;
      editedAt.set(noteId, now);
      for (const listener of listeners) listener();
    };
    text.observe(edited);
    return () => text.unobserve(edited);
  }, [noteId, session, live]);
}

/** When a note was last edited, in seconds, and it draws again as that grows old. */
export function useEditedAt(noteId: string | undefined, saved: number | undefined): number {
  const live = useSyncExternalStore(subscribe, () => (noteId && editedAt.get(noteId)) || 0);
  const [, setMinute] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setMinute((count) => count + 1), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);
  // The server saves live edits a little later.
  return Math.max(live, saved ?? 0);
}
