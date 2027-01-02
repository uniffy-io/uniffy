import { mentionsAsWords } from "@shared/mentions/mentionText";

/** A note that is written and not created yet. `files` were uploaded for it. */
export type NewNote = { title: string; content: string; files: string[] };

/** One that this device kept. */
export type NewNoteDraft = NewNote & { id: string };

/** A kept note for a person to read. */
export function draftWords({ title, content }: NewNote): string {
  return [title, mentionsAsWords(content)].filter((part) => part.trim()).join("\n\n");
}

/** A kept note behind what is written by now, and the text that this adds to its end. */
export function withDraft(now: NewNote, draft: NewNote): { whole: NewNote; added: string } {
  const takesTitle = !now.title.trim();
  const text = takesTitle ? draft.content : `${draft.title}\n\n${draft.content}`.trim();
  const added = now.content.trim() ? `\n\n${text}` : text;
  const whole = {
    title: takesTitle ? draft.title : now.title,
    content: now.content.trimEnd() + added,
    files: [...now.files, ...draft.files],
  };
  return { whole, added };
}
