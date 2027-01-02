import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { addOnlineListener } from "@core/api/connectivity";
import { createKeptText } from "@shared/realtime/keptTexts";

/**
 * Keeps a text on the device until its page has saved it, so neither a closed app nor a lost network
 * takes it, and offers what an earlier page left behind.
 */
export function useKeptText<T extends object>(
  /** Null as long as there is nothing to keep it for. */
  key: string | null,
  /** Null as long as nothing is written. */
  text: T | null,
) {
  const [id] = useState(() => `${Date.now()}.${Math.random().toString(36).slice(2)}`);
  const [drafts, setDrafts] = useState<(T & { id: string })[]>([]);
  const own = useRef<ReturnType<typeof createKeptText<T>> | null>(null);

  useEffect(() => {
    if (!key) return;
    const kept = createKeptText<T>(key, id);
    own.current = kept;
    let isOpen = true;
    let isRead = false;
    const read = () =>
      kept.others().then(
        (found) => {
          isRead = true;
          if (isOpen) setDrafts(found);
        },
        // The key of the drafts can need the server.
        (error) => console.warn("[drafts] kept texts could not be read", error),
      );
    void read();
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") kept.flushQuietly();
    });
    const removeOnline = addOnlineListener((online) => {
      if (!online) return;
      kept.flushQuietly();
      if (!isRead) void read();
    });
    return () => {
      isOpen = false;
      appState.remove();
      removeOnline();
      kept.flushQuietly();
      own.current = null;
      setDrafts([]);
    };
  }, [key, id]);

  useEffect(() => own.current?.keep(text), [key, text]);

  const drop = useCallback(async (draftId: string) => {
    await own.current?.discard(draftId);
    setDrafts((all) => all.filter((draft) => draft.id !== draftId));
  }, []);

  /** Goes on with a draft. Its copy goes once `whole`, which has its text, is stored. */
  const take = useCallback(
    async (draftId: string, whole: T) => {
      own.current?.keep(whole);
      await own.current?.flush();
      await drop(draftId);
    },
    [drop],
  );

  /** The text was saved or thrown away. */
  const forget = useCallback(() => {
    void own.current
      ?.forget()
      .catch((error) => console.warn("[drafts] a kept text could not be deleted", error));
  }, []);

  return { drafts, take, drop, forget };
}
