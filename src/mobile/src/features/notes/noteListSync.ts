import type { QueryClient } from "@tanstack/react-query";
import { noteTreeKeys } from "@features/notes/noteTree";

// A folder tells of every note in it at once. The spread keeps many phones from asking together.
const EVENT_DELAY_MS = 300;
const EVENT_SPREAD_MS = 300;

const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** Every list that names notes. Only the ones on screen are read again now. */
export function readNoteListsAgain(client: QueryClient, organizationId: string): void {
  for (const queryKey of [
    noteTreeKeys.all(organizationId),
    ["notes", organizationId],
    ["notes-graph", organizationId],
  ]) {
    void client.invalidateQueries({ queryKey });
  }
}

/** A note was deleted, restored, moved or shared somewhere else. */
export function noteAccessChanged(
  client: QueryClient,
  organizationId: string,
  noteId: string,
): void {
  // An open note offers what the person may do with it now.
  void client.invalidateQueries({ queryKey: ["note", organizationId, noteId] });
  noteListsChanged(client, organizationId);
}

/** Reads the lists of notes again a moment later, once for many events. */
export function noteListsChanged(client: QueryClient, organizationId: string): void {
  if (waiting.has(organizationId)) return;
  waiting.set(
    organizationId,
    setTimeout(
      () => {
        waiting.delete(organizationId);
        readNoteListsAgain(client, organizationId);
      },
      EVENT_DELAY_MS + Math.random() * EVENT_SPREAD_MS,
    ),
  );
}
