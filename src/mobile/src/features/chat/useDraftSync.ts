import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { useDrafts } from "@features/chat/useChat";
import { draftKey } from "@features/chat/chatSerializer";
import { deleteDraftOptions, removeDraftFromCache, saveDraftOptions } from "@features/chat/drafts";
import { sourceOf, type ShownText } from "@shared/mentions/shownText";

const SAVE_DEBOUNCE_MS = 1500;

/**
 * Keeps a composer's text in sync with the server-side draft for one channel
 * or thread: hydrates the composer once, debounce-saves local edits, applies
 * remote changes only while there are no unsaved local edits (last-write-wins),
 * and flushes pending text when the screen unmounts.
 */
export function useDraftSync(args: {
  channelId: string;
  rootMessageId?: string;
  shown: ShownText;
  /** Shows a stored draft in the composer. */
  load: (source: string) => void;
  editing?: boolean;
}): { flushOnSend: () => void } {
  const { channelId, shown, load, editing = false } = args;
  const draft = useMemo(() => sourceOf(shown), [shown]);
  const rootMessageId = args.rootMessageId || undefined;
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const draftsQuery = useDrafts();

  const key = draftKey(channelId, rootMessageId);
  const savedContent = draftsQuery.data?.[key]?.content;

  // The canonical text this screen believes the server holds ("" = no draft).
  // Saves diff against it to skip no-op writes; remote events apply only when
  // the composer still matches it (no unsaved local edits).
  const lastSyncedRef = useRef("");
  const hydratedKeyRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflightSaveRef = useRef<Promise<unknown> | null>(null);

  const { mutateAsync: saveDraft } = useMutation(saveDraftOptions(queryClient, organizationId));
  const { mutate: deleteDraft } = useMutation(deleteDraftOptions(queryClient, organizationId));

  const syncNow = useCallback(
    (canonical: string) => {
      if (canonical === lastSyncedRef.current) return;
      lastSyncedRef.current = canonical;
      if (canonical.trim()) {
        const save = saveDraft({ channelId, rootMessageId, content: canonical }).catch(() => {});
        inflightSaveRef.current = save;
        void save.finally(() => {
          if (inflightSaveRef.current === save) inflightSaveRef.current = null;
        });
      } else {
        deleteDraft({ channelId, rootMessageId });
      }
    },
    [channelId, rootMessageId, saveDraft, deleteDraft],
  );

  // Hydrate once per draft key, when the first drafts snapshot arrives. Text
  // the user already typed wins over the stored draft; the next debounced
  // save then overwrites the server copy. An edit that has the composer waits,
  // or the empty composer after it would delete the stored draft.
  useEffect(() => {
    if (draftsQuery.data === undefined || hydratedKeyRef.current === key || editing) return;
    hydratedKeyRef.current = key;
    const saved = draftsQuery.data[key];
    lastSyncedRef.current = saved?.content ?? "";
    if (saved && draft.length === 0) load(saved.content);
  }, [draftsQuery.data, key, draft, editing, load]);

  // Remote apply: another session changed the draft. Re-hydrate only when the
  // local composer has no unsaved edits, so live typing is never clobbered.
  useEffect(() => {
    if (hydratedKeyRef.current !== key || editing) return;
    const remote = savedContent ?? "";
    if (remote === lastSyncedRef.current) return;
    if (draft !== lastSyncedRef.current) return;
    load(remote);
    lastSyncedRef.current = remote;
  }, [savedContent, key, draft, editing, load]);

  useEffect(() => {
    if (editing) return;
    const timer = setTimeout(() => {
      if (timerRef.current === timer) timerRef.current = null;
      syncNow(draft);
    }, SAVE_DEBOUNCE_MS);
    timerRef.current = timer;
    return () => {
      clearTimeout(timer);
      if (timerRef.current === timer) timerRef.current = null;
    };
  }, [draft, editing, syncNow]);

  // Unmount flush: persist whatever the debounce had not shipped yet. syncNow
  // no-ops when everything already matches the server.
  const composeStateRef = useRef({ draft, editing });
  useEffect(() => {
    composeStateRef.current = { draft, editing };
  }, [draft, editing]);
  useEffect(() => {
    return () => {
      const state = composeStateRef.current;
      if (state.editing) return;
      syncNow(state.draft);
    };
  }, [syncNow]);

  // Called before sending the composed message: the server clears the draft
  // inside the send pipeline. A save already on the wire cannot be recalled
  // and may land after that clear, resurrecting the row; a compensating
  // delete issued once it settles wins regardless of ordering (skipped if a
  // newer draft synced in the meantime).
  const flushOnSend = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    lastSyncedRef.current = "";
    removeDraftFromCache(queryClient, organizationId, key);
    const inflight = inflightSaveRef.current;
    if (inflight) {
      void inflight.finally(() => {
        if (lastSyncedRef.current === "") {
          deleteDraft({ channelId, rootMessageId });
        }
      });
    }
  }, [queryClient, organizationId, key, deleteDraft, channelId, rootMessageId]);

  return { flushOnSend };
}
