import type { KeptText } from "@core/auth/sessionEvents";
import {
  discardDraft,
  discardGeneration,
  listDraftKeys,
  readStoredDrafts,
  saveTextDraft,
  storedGenerations,
} from "@shared/realtime/draftStorage";

const SAVE_DELAY_MS = 500;
const NEW_NOTE = "NOTE.new";
const SERIES = "SERIES";

/** A note that is written and not created yet. `files` were uploaded for it. */
export type NewNote = { title: string; content: string; files: string[] };

/** Where the new notes of a person are kept. It is no document, so no note of the server shares it. */
export const newNoteKey = (userId: string, organizationId: string): string =>
  `realtime.${userId}.${organizationId}.${NEW_NOTE}`;

/** Where the description of a series is kept, apart from the live one of a single event. */
export const seriesKey = (userId: string, organizationId: string, eventId: string): string =>
  `realtime.${userId}.${organizationId}.${SERIES}.${eventId}`;

/** What a key holds that only its person can save. Null for the draft of a live document. */
export function keptKind(key: string): KeptText["kind"] | null {
  const [, , , type, id] = key.split(".");
  if (type === SERIES) return "description";
  return `${type}.${id}` === NEW_NOTE ? "note" : null;
}

/** Every kept text of a person on this device, one entry each. */
export async function listKeptTexts(userId: string): Promise<KeptText[]> {
  const texts: KeptText[] = [];
  for (const key of await listDraftKeys(userId)) {
    const kind = keptKind(key);
    if (!kind) continue;
    const organizationId = key.split(".")[2];
    const lineages = new Set(await storedGenerations(key));
    texts.push(...[...lineages].map(() => ({ organizationId, kind })));
  }
  return texts;
}

// Text without a document counts as unmerged, so nothing tries to send it to an item.
const generationOf = (id: string) => `unmerged:${id}`;

/**
 * Keeps the text of an item that is gone where its person writes the next new note. `id` names its
 * source, so keeping it once more replaces it.
 */
export async function keepAsNewNote(key: string, id: string, content: string): Promise<void> {
  const [, userId, organizationId] = key.split(".");
  const note: NewNote = { title: "", content, files: [] };
  await saveTextDraft(newNoteKey(userId, organizationId), JSON.stringify(note), null, id);
}

/**
 * Keeps one text on the device while it is written and nothing else has it yet, sealed like the
 * drafts of live documents and gone with them at sign-out. `id` tells it from the ones that were
 * left behind before.
 */
export function createKeptText<T extends object>(key: string, id: string) {
  // What the device has to hold, as soon as it differs from what it holds.
  let waiting: { text: T | null } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let isStored = false;
  let isOver = false;

  const flush = async (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    const write = waiting;
    if (!write || isOver) return;
    waiting = null;
    try {
      if (write.text) await saveTextDraft(key, JSON.stringify(write.text), null, id);
      else if (isStored) await discardGeneration(key, generationOf(id));
      isStored = write.text !== null;
    } catch (error) {
      waiting ??= write;
      throw error;
    }
  };
  // The next change, and the way back online, try it again. The storage has logged the failure.
  const flushQuietly = () => void flush().catch(() => {});

  return {
    /** Takes the newest text, or null when nothing is written. */
    keep(text: T | null): void {
      if (isOver || (!text && !isStored && !waiting)) return;
      waiting = { text };
      timer ??= setTimeout(flushQuietly, SAVE_DELAY_MS);
    },
    flush,
    flushQuietly,
    /** The text was saved or thrown away. */
    async forget(): Promise<void> {
      if (timer) clearTimeout(timer);
      isOver = true;
      await discardGeneration(key, generationOf(id));
    },
    /** What was written before and neither saved nor thrown away. */
    async others(): Promise<(T & { id: string })[]> {
      const stored = await readStoredDrafts(key);
      return stored.flatMap(({ id: draftId, generation, text }) => {
        if (generation === generationOf(id)) return [];
        try {
          return [{ ...(JSON.parse(text) as T), id: draftId }];
        } catch {
          return [];
        }
      });
    },
    discard: (draftId: string): Promise<void> => discardDraft(key, draftId),
  };
}
