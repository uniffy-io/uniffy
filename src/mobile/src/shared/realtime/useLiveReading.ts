import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { keepLiveText, newestText, useNewestText } from "@shared/realtime/liveTexts";
import { docNameOf, useCoEditing, type LiveContentType } from "@shared/realtime/useCoEditing";
import { refusesEdits } from "@shared/realtime/protocol";
import { tickIn, type DrawnBox } from "@shared/markdown/boxes";
import { tickHaptic } from "@shared/navigation/hubHaptics";

/**
 * A text while it is read. It follows the edits of others, and who may edit it can tick its boxes,
 * which also works without a network.
 */
export function useLiveReading({
  contentType,
  contentId,
  organizationId,
  answer,
  readAt,
  allowedAt = readAt,
  enabled,
  canEdit,
}: {
  contentType: LiveContentType;
  /** Undefined for a text that has no live document. */
  contentId: string | undefined;
  organizationId: string | null;
  /** What the server answered, until the live document is there. */
  answer: string;
  readAt: number;
  /** When the role of the person was read, if that is another answer. */
  allowedAt?: number;
  enabled: boolean;
  canEdit: boolean;
}) {
  const docName = contentId ? docNameOf(contentType, contentId) : "";
  const [first] = useState(() => newestText(docName, answer, readAt));
  // A tick, or a text kept on the device, that is not in the document yet.
  const [waiting, setWaiting] = useState<string | null>(null);
  const shown = useRef(first);
  const loaded = useRef(first);
  const isLive = useRef(false);

  const coEdit = useCoEditing({
    contentType,
    contentId,
    enabled,
    readOnly: !canEdit,
    organizationId,
    allowedAt,
    answer,
    getLocalCanonical: () => shown.current,
    getLoadedCanonical: () => loaded.current,
    applyRemote: (text) => {
      shown.current = text;
      if (isLive.current) keepLiveText(docName, text, answer);
      else setWaiting(text);
    },
  });
  const { live, changeDocument, session, status, persistence, forgetInputBase } = coEdit;
  // While the document is there, no answer is newer.
  const newest = useNewestText(docName, answer, live ? 0 : readAt);
  const content = waiting ?? newest;

  // Before the paint, or the page would show the text of before for one picture.
  useLayoutEffect(() => {
    isLive.current = live;
    if (!live) return;
    keepLiveText(docName, shown.current, answer);
    // eslint-disable-next-line react/react-compiler
    setWaiting(null);
  }, [live, docName, answer]);

  // An editor can write while this page waits below it, so the page starts with what is newest.
  useEffect(() => {
    if (enabled) return;
    // eslint-disable-next-line react/react-compiler
    setWaiting(null);
    forgetInputBase();
  }, [enabled, forgetInputBase]);
  useEffect(() => {
    if (live || waiting !== null) return;
    // Also when the text stayed the same, or the next document would get again what others wrote.
    loaded.current = newest;
    if (newest === shown.current) return;
    shown.current = newest;
    forgetInputBase();
  }, [live, waiting, newest, forgetInputBase]);

  const canTick = canEdit && enabled && !refusesEdits(status);
  const tick = useCallback(
    (box: DrawnBox) => {
      const ticked = changeDocument((text) => {
        const found = tickIn(box, text);
        return found && { index: found.index, deleteCount: 1, insert: found.insert };
      });
      if (ticked) tickHaptic();
    },
    [changeDocument],
  );

  return { content, session, status, persistence, live, tick: canTick ? tick : undefined };
}

export type LiveReading = ReturnType<typeof useLiveReading>;
