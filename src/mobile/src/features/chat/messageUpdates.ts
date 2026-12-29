import type { SerializedMessage } from "@features/chat/chatSerializer";

/**
 * An update event carries what an edit or the end of an agent run changes. It leaves out the
 * sender's name, files, reactions and reply count, so those stay as the held row has them.
 */
export function applyMessageUpdate(
  rows: SerializedMessage[],
  update: SerializedMessage,
): SerializedMessage[] {
  if (!rows.some((row) => row.id === update.id)) return rows;
  return rows.map((row) =>
    row.id === update.id
      ? {
          ...row,
          content: update.content,
          editedAtSeconds: update.editedAtSeconds ?? row.editedAtSeconds,
          // An edit names no metadata; every other update carries all of it.
          metadata: Object.keys(update.metadata).length > 0 ? update.metadata : row.metadata,
        }
      : row,
  );
}
