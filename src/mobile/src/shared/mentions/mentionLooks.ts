import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onUserSignOut } from "@core/auth/sessionEvents";
import type { MentionDisplay } from "@core/providers/ThemeContext";

/** The kind of text a mention stands in. What a person chose for it holds for that kind only. */
export type MentionPlace = "notes" | "chat" | "projects" | "calendar" | "comments" | "files";

/** Set around words that can hold a card. Everywhere else a mention is always text. */
export const MentionPlaceContext = createContext<MentionPlace | null>(null);

export const useMentionPlace = () => useContext(MentionPlaceContext);

const STORAGE_KEY = "uniffy_mention_looks";
const KEPT = 500;

/** The oldest choice comes first. */
let chosen = new Map<string, MentionDisplay>();
const listeners = new Set<() => void>();

const keyOf = (place: MentionPlace, urn: string) => `${place}:${urn}`;

function replace(next: Map<string, MentionDisplay>) {
  chosen = next;
  for (const listener of listeners) listener();
}

// Read when the app starts, so a text has its final height when it is first drawn.
AsyncStorage.getItem(STORAGE_KEY)
  .then((stored) => {
    if (!stored) return;
    const entries = JSON.parse(stored) as [string, MentionDisplay][];
    replace(new Map([...entries, ...chosen]));
  })
  .catch(() => {});

onUserSignOut(async () => {
  replace(new Map());
  await AsyncStorage.removeItem(STORAGE_KEY);
});

export function chooseMentionLook(place: MentionPlace, urn: string, look: MentionDisplay): void {
  const key = keyOf(place, urn);
  const entries = [...chosen].filter(([other]) => other !== key).slice(1 - KEPT);
  const next = new Map([...entries, [key, look] as const]);
  replace(next);
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify([...next])).catch(() => {});
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What a person chose for these mentions. Only a choice for one of them draws the caller again. */
export function useChosenLooks(
  place: MentionPlace | null | undefined,
  urns: readonly string[],
): (urn: string) => MentionDisplay | undefined {
  const looks = useSyncExternalStore(subscribe, () =>
    place ? urns.map((urn) => chosen.get(keyOf(place, urn)) ?? "").join() : "",
  );
  return useCallback(
    (urn: string) => (looks && place ? chosen.get(keyOf(place, urn)) : undefined),
    [looks, place],
  );
}
