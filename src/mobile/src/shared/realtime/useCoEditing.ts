import { useCallback, useEffect, useRef, useState } from "react";
import {
  createTextBinding,
  type TextBinding,
  type TextBindingCallbacks,
} from "@shared/realtime/textBinding";
import { useNamedSession } from "@shared/realtime/useNamedSession";
import type { DocSession } from "@shared/realtime/docSession";
import { refusesEdits, type RealtimeStatus } from "@shared/realtime/protocol";
import type { TextDelta } from "@shared/lib/textDiff";
import type { PersistenceState } from "@shared/realtime/persistenceState";
import type { MobileRecoveredDraft } from "@shared/realtime/draftStorage";
import { saveTextDraft, saveDraft, readStoredDrafts } from "@shared/realtime/draftStorage";
import { hydrateOfflineDraft, offlineReplayBase } from "@shared/realtime/draftRecovery";
import { keepLiveText } from "@shared/realtime/liveTexts";
import { useAuth } from "@core/providers/AuthContext";

/** The items whose text is a live document. */
export type LiveContentType = "NOTE" | "TASK" | "CALENDAR_EVENT";

export const docNameOf = (contentType: LiveContentType, contentId: string) =>
  `${contentType}:${contentId}`;

export interface CoEditing {
  session: DocSession | null;
  status: RealtimeStatus;
  persistence: PersistenceState;
  recoveredDrafts: MobileRecoveredDraft[];
  restoreRecoveredDraft(draft: MobileRecoveredDraft): Promise<void>;
  discardRecoveredDraft(id: string): Promise<void>;
  /** The current session has completed its initial merge. */
  live: boolean;
  ownsContent: boolean;
  /** `from` is the text that the person changed, which can be one from before a merge. */
  scheduleLocalPush(canonical: string, from?: string): void;
  flushLocalPush(): void;
  /** Changes one place of the newest text. False when `find` sees no place for it. */
  changeDocument(find: (text: string) => TextDelta | null): boolean;
  /** Commit a deferred remote merge now (call on input blur). */
  applyPendingRemote(): void;
  /** Resolves false while some edit exists only in memory, so Done must stay open. */
  persistLocally(): Promise<boolean>;
  /** The next session starts from the text that is loaded then. */
  forgetInputBase(): void;
}

/** Binds a plain-text markdown field to the live doc of its content for one session at a time. */
export function useCoEditing(
  opts: {
    contentType: LiveContentType;
    contentId: string | undefined;
    enabled: boolean;
    readOnly?: boolean;
    /** Organization the content was loaded in. */
    organizationId?: string | null;
    /** When the server last said that the person may open the content. */
    allowedAt?: number;
    /** The text of its last answer. */
    answer?: string;
  } & TextBindingCallbacks,
): CoEditing {
  const { contentType, contentId, readOnly } = opts;
  const { user, organizationId } = useAuth();
  // Content loaded in one organization never attaches or keeps drafts under another, even while
  // a switch or a lost grant leaves its screen mounted.
  const inOrganization = !opts.organizationId || opts.organizationId === organizationId;
  const controllerRef = useRef<TextBinding | null>(null);
  const inputBase = useRef<{ contentId: string | undefined; text: string } | null>(null);
  const callbacksRef = useRef(opts);
  useEffect(() => {
    callbacksRef.current = opts;
  });
  // Flush in-flight local edits while the doc and socket are still live; the
  // binding effect's own cleanup runs after the detach and is too late.
  const onBeforeDetach = useCallback(() => {
    const controller = controllerRef.current;
    controller?.flush();
    const text = controller?.getInputBase();
    if (text !== null && text !== undefined) inputBase.current = { contentId, text };
    const newest = controller?.getText();
    if (contentId && newest !== null && newest !== undefined) {
      keepLiveText(docNameOf(contentType, contentId), newest, callbacksRef.current.answer ?? "");
    }
  }, [contentType, contentId]);

  const {
    session,
    status,
    persistence,
    recoveredDrafts,
    discardRecoveredDraft,
    trackDraftWrite,
    persistLocally,
  } = useNamedSession({
    contentType,
    contentId,
    enabled: opts.enabled && inOrganization,
    readOnly,
    onBeforeDetach,
    allowedAt: opts.allowedAt,
  });
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null);
  const [draftId] = useState(() => `${Date.now()}.${Math.random().toString(36).slice(2)}`);
  const draftLineage = useRef(draftId);
  const live = session !== null && liveSessionId === session.sessionId;
  // Ahead of the render that shows `live`, so a key pressed in between reaches the document too.
  const bindingLive = useRef(false);

  useEffect(() => {
    if (!session) {
      // eslint-disable-next-line react/react-compiler
      setLiveSessionId(null);
      controllerRef.current = null;
      return;
    }
    let cancelled = false;
    let consumedText: string | null = null;
    let restoredDraft: MobileRecoveredDraft | null = null;
    let replayed = true;
    const prepared = session.initialDrafts
      .then((drafts) => {
        if (cancelled || readOnly) return;
        const restored = hydrateOfflineDraft(drafts, callbacksRef.current);
        restoredDraft = restored;
        if (restored) draftLineage.current = restored.generation.slice("unmerged:".length);
      })
      .catch((error) => console.warn("[realtime] offline draft recovery failed", error));
    const binding = createTextBinding({
      ydoc: session.ydoc,
      origin: session.sessionId,
      whenSynced: Promise.all([session.whenSynced, prepared]).then(() => {}),
      // Read through the ref so the screen's per-render callbacks stay current.
      callbacks: {
        getLocalCanonical: () => {
          const text = callbacksRef.current.getLocalCanonical();
          consumedText = text;
          return text;
        },
        getLoadedCanonical: () => {
          if (restoredDraft) {
            const base = offlineReplayBase(
              restoredDraft,
              session.ydoc.getText("markdown").toString(),
            );
            if (base !== null) return base;
            replayed = false;
            return callbacksRef.current.getLocalCanonical();
          }
          return inputBase.current && inputBase.current.contentId === contentId
            ? inputBase.current.text
            : callbacksRef.current.getLoadedCanonical();
        },
        applyRemote: (canonical, mapIndex) => callbacksRef.current.applyRemote(canonical, mapIndex),
        isComposing: () => callbacksRef.current.isComposing?.() ?? false,
      },
      onLive: (localPreserved) => {
        bindingLive.current = true;
        setLiveSessionId(session.sessionId);
        if (
          !readOnly &&
          replayed &&
          localPreserved &&
          (restoredDraft !== null || consumedText !== callbacksRef.current.getLoadedCanonical())
        ) {
          const lineage = draftLineage.current;
          const text = consumedText;
          // Retire text copies only after the merged causal document is durable.
          void saveDraft(session.storageKey, session.ydoc)
            .then(async () => {
              const drafts = await readStoredDrafts(session.storageKey);
              for (const draft of drafts) {
                if (draft.generation === `unmerged:${lineage}` && draft.text === text)
                  await discardRecoveredDraft(draft.id);
              }
            })
            .catch((error) => console.warn("[realtime] merged draft storage failed", error));
        }
      },
    });
    controllerRef.current = binding;
    return () => {
      cancelled = true;
      binding.dispose();
      bindingLive.current = false;
      controllerRef.current = null;
    };
  }, [session, contentId, readOnly, discardRecoveredDraft]);

  const scheduleLocalPush = useCallback(
    (canonical: string, from?: string) => {
      if (readOnly || !inOrganization) return;
      if (bindingLive.current) controllerRef.current?.schedule(canonical, from);
      else if (user?.id && organizationId && contentId) {
        void trackDraftWrite(
          saveTextDraft(
            `realtime.${user.id}.${organizationId}.${contentType}.${contentId}`,
            canonical,
            inputBase.current && inputBase.current.contentId === contentId
              ? inputBase.current.text
              : callbacksRef.current.getLoadedCanonical(),
            draftLineage.current,
          ),
        );
      }
    },
    [user, organizationId, inOrganization, contentType, contentId, readOnly, trackDraftWrite],
  );
  const flushLocalPush = useCallback(() => {
    controllerRef.current?.flush();
  }, []);
  const changeDocument = useCallback(
    (find: (text: string) => TextDelta | null): boolean => {
      if (readOnly || !inOrganization) return false;
      if (bindingLive.current) return controllerRef.current?.change(find) ?? false;
      const text = callbacksRef.current.getLocalCanonical();
      const found = find(text);
      if (!found) return false;
      const { index, deleteCount, insert } = found;
      const next = text.slice(0, index) + insert + text.slice(index + deleteCount);
      callbacksRef.current.applyRemote(next, (place) => place);
      scheduleLocalPush(next);
      return true;
    },
    [readOnly, inOrganization, scheduleLocalPush],
  );
  const forgetInputBase = useCallback(() => {
    inputBase.current = null;
  }, []);
  const applyPendingRemote = useCallback(() => {
    controllerRef.current?.applyNow();
  }, []);

  const restoreRecoveredDraft = useCallback(
    async (draft: MobileRecoveredDraft) => {
      if (!session || readOnly || refusesEdits(status)) return;
      controllerRef.current?.flush();
      controllerRef.current?.applyNow();
      const current = callbacksRef.current.getLocalCanonical();
      const text = current ? `${current}\n\n${draft.text}` : draft.text;
      callbacksRef.current.applyRemote(text, (index) => Math.min(index, text.length));
      if (live) {
        controllerRef.current?.schedule(text, current);
        controllerRef.current?.flush();
        controllerRef.current?.applyNow();
        await saveDraft(session.storageKey, session.ydoc);
      } else {
        await saveTextDraft(
          session.storageKey,
          text,
          callbacksRef.current.getLoadedCanonical(),
          draftLineage.current,
        );
      }
    },
    [session, live, readOnly, status],
  );

  return {
    session,
    status,
    persistence,
    live,
    ownsContent: contentId !== undefined,
    recoveredDrafts,
    restoreRecoveredDraft,
    discardRecoveredDraft,
    scheduleLocalPush,
    flushLocalPush,
    changeDocument,
    applyPendingRemote,
    persistLocally,
    forgetInputBase,
  };
}
