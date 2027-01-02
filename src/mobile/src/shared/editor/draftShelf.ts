import { showClosed } from "@shared/editor/closedBlocks";
import { caretAt } from "@shared/editor/textChanges";
import { splice, type ShownEdit, type ShownText } from "@shared/mentions/shownText";
import type { CoEditing } from "@shared/realtime/useCoEditing";

/** Texts that this device kept and the page does not have. */
export type DraftShelf = {
  list: readonly { id: string; text: string }[];
  insert: (id: string) => Promise<void>;
  discard: (id: string) => Promise<void>;
  /** An inserted draft is gone from the shelf, so its sheet can close. */
  closesAfterInsert?: boolean;
  /** An inserted draft takes the place of the text. Any other one goes to its end. */
  replaces?: boolean;
};

/** What could not be merged into a live document. An inserted draft stays until it is discarded. */
export function draftShelfOf({
  recoveredDrafts,
  restoreRecoveredDraft,
  discardRecoveredDraft,
}: CoEditing): DraftShelf {
  return {
    list: recoveredDrafts,
    insert: async (id) => {
      const draft = recoveredDrafts.find((kept) => kept.id === id);
      if (draft) await restoreRecoveredDraft(draft);
    },
    discard: discardRecoveredDraft,
  };
}

/** Puts a source behind the text. The signs of files that still upload are in no source and stay. */
export function atEnd(now: ShownText, added: string): ShownEdit {
  const next = splice(now, now.text.trimEnd().length, now.text.length, showClosed(added));
  return { shown: next, selection: caretAt(next.text.length) };
}
