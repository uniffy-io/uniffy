import { useCallback, useEffect, useRef } from "react";
import type React from "react";
import { sendOrRetry } from "@shared/lib/alertFailure";
import { useUpdateNote } from "@features/notes/useNoteMutations";

const TITLE_SAVE_DELAY_MS = 1000;

type AutosaveInput = {
  noteId: string | undefined;
  title: string;
  /** An existing note is loaded and may be changed. */
  enabled: boolean;
  /** Organization the fields were loaded in, and the one of the session. */
  initializedIn: string | null;
  organizationId: string | null;
  lastSavedTitleRef: React.RefObject<string | null>;
};

/**
 * Saves the title of an open note by request. It lives outside the live document, and a write of
 * metadata alone does not bump the version of the note, so it cannot clobber the saves of the text.
 */
export function useNoteAutosave({
  noteId,
  title,
  enabled,
  initializedIn,
  organizationId,
  lastSavedTitleRef,
}: AutosaveInput): { flushTitleSave: () => void } {
  const updateNote = useUpdateNote({ networkMode: "online" });

  const titleRef = useRef(title);
  useEffect(() => {
    titleRef.current = title;
  }, [title]);
  const titleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTitle = useCallback(
    (next: string) => {
      if (!noteId) return;
      // Kept on a failure too, or every key pressed in the text would ask again.
      lastSavedTitleRef.current = next;
      sendOrRetry(
        () => updateNote.mutateAsync({ noteId, title: next }),
        "Title not saved",
        "The note kept its old title.",
      );
    },
    [noteId, updateNote, lastSavedTitleRef],
  );
  const scheduleTitleSave = useCallback(
    (next: string) => {
      if (titleTimerRef.current) clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
      if (next === lastSavedTitleRef.current) return;
      titleTimerRef.current = setTimeout(() => {
        titleTimerRef.current = null;
        saveTitle(next);
      }, TITLE_SAVE_DELAY_MS);
    },
    [saveTitle, lastSavedTitleRef],
  );
  const flushTitleSave = useCallback(() => {
    if (!titleTimerRef.current) return;
    clearTimeout(titleTimerRef.current);
    titleTimerRef.current = null;
    const next = titleRef.current;
    if (next !== lastSavedTitleRef.current) saveTitle(next);
  }, [saveTitle, lastSavedTitleRef]);

  // Leaving the note's organization drops what was loaded from it, and a pending title save
  // that would otherwise go out under the new organization.
  useEffect(() => {
    if (initializedIn === null || initializedIn === organizationId) return;
    lastSavedTitleRef.current = null;
    if (titleTimerRef.current) clearTimeout(titleTimerRef.current);
    titleTimerRef.current = null;
  }, [initializedIn, organizationId, lastSavedTitleRef]);

  useEffect(() => {
    if (enabled) scheduleTitleSave(title);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, enabled]);

  return { flushTitleSave };
}
