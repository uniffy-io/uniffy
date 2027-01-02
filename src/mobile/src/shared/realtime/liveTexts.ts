import { useCallback, useSyncExternalStore } from "react";
import { onAuthBoundary } from "@core/auth/sessionEvents";

/** The server writes live edits into the item at a checkpoint, and its answers lag behind by that. */
const SERVER_LAG_MS = 20_000;
const KEPT = 30;

type LiveText = {
  text: string;
  /** What the server had answered by then. */
  answered: string;
  at: number;
};

const texts = new Map<string, LiveText>();
const listeners = new Set<() => void>();

onAuthBoundary(() => texts.clear());

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Remembers the text of a live document, for the time after it. */
export function keepLiveText(docName: string, text: string, answered: string): void {
  texts.delete(docName);
  texts.set(docName, { text, answered, at: Date.now() });
  if (texts.size > KEPT) texts.delete(texts.keys().next().value!);
  for (const listener of listeners) listener();
}

/** The text to show without a live document: an answer that is older than the last one loses. */
export function newestText(docName: string, answer: string, answeredAt: number): string {
  const live = texts.get(docName);
  if (!live) return answer;
  const isLate = answer === live.answered || answeredAt < live.at + SERVER_LAG_MS;
  return isLate ? live.text : answer;
}

export function useNewestText(docName: string, answer: string, answeredAt: number): string {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => newestText(docName, answer, answeredAt), [docName, answer, answeredAt]),
  );
}
