import { useCallback, useMemo } from "react";
import { useAuth } from "@core/providers/AuthContext";
import {
  draftWords,
  withDraft,
  type NewNote,
  type NewNoteDraft,
} from "@features/notes/newNoteDrafts";
import { newNoteKey } from "@shared/realtime/keptTexts";
import { useKeptText } from "@shared/realtime/useKeptText";

/** Keeps a new note on the device until it is created, and offers what an earlier one left behind. */
export function useNewNoteDraft(
  /** Null for a note that exists, and until the fields are filled. */
  organizationId: string | null,
  /** Null as long as nothing is written. */
  note: NewNote | null,
) {
  const { user } = useAuth();
  const key = user?.id && organizationId ? newNoteKey(user.id, organizationId) : null;
  const { drafts, take: goOnWith, drop, forget } = useKeptText<NewNote>(key, note);

  /** Joins a kept note with what is written. */
  const take = useCallback(
    async ({ id, ...draft }: NewNoteDraft, now: NewNote) => {
      const joined = withDraft(now, draft);
      await goOnWith(id, joined.whole);
      return joined;
    },
    [goOnWith],
  );

  return {
    drafts: useMemo(() => drafts.map((draft) => ({ ...draft, text: draftWords(draft) })), [drafts]),
    take,
    drop,
    forget,
  };
}
