import type { SerializedMessage } from "@features/chat/chatSerializer";
import type { SendRequest } from "@features/chat/pendingSends";

export function localSend(
  request: SendRequest,
  userId: string,
  failed: boolean,
  name = "You",
): SerializedMessage {
  const now = new Date();
  return {
    id: `optimistic-${request.clientMessageId}`,
    clientMessageId: request.clientMessageId,
    channelId: request.channelId,
    senderId: userId,
    senderType: "USER",
    content: request.content,
    rootId: request.rootId ?? null,
    replyToId: request.replyToId ?? null,
    replyContext: null,
    threadReplyContext: null,
    editedAtSeconds: null,
    isDeleted: false,
    isPinned: false,
    metadata: {
      optimistic: "1",
      ...(failed ? { failed: "1" } : {}),
      ...(request.attachmentFileIds?.length
        ? { attachmentIds: request.attachmentFileIds.join(",") }
        : {}),
    },
    createdAtSeconds: now.getTime() / 1000,
    createdAtIso: now.toISOString(),
    timeLabel: failed ? "Send not confirmed" : "Sending...",
    replyCount: 0,
    reactions: [],
    senderName: name,
    senderAvatarUrl: null,
    attachments: [],
  };
}

/** Written on this phone and not confirmed by the server. */
export function isUnsent(row: SerializedMessage): boolean {
  return row.metadata.optimistic === "1";
}

/** The server's order, with the unsent ones after all others: it dates a message when it arrives. */
export function newestFirst(a: SerializedMessage, b: SerializedMessage): number {
  const unsent = Number(isUnsent(b)) - Number(isUnsent(a));
  if (unsent) return unsent;
  const later = b.createdAtSeconds - a.createdAtSeconds;
  if (later || isUnsent(a)) return later;
  return a.id < b.id ? 1 : -1;
}

/** A send that is tried again keeps its place among the unsent ones. */
function inItsPlace(row: SerializedMessage, existing: SerializedMessage[]): SerializedMessage {
  const held = isUnsent(row) && existing.find((other) => other.id === row.id);
  return held
    ? { ...row, createdAtSeconds: held.createdAtSeconds, createdAtIso: held.createdAtIso }
    : row;
}

export function mergeSendRows(
  existing: SerializedMessage[],
  incoming: SerializedMessage[],
): SerializedMessage[] {
  incoming = incoming
    .filter(
      (row) =>
        !isUnsent(row) ||
        !existing.some(
          (saved) =>
            !isUnsent(saved) &&
            saved.clientMessageId === row.clientMessageId &&
            saved.senderId === row.senderId,
        ),
    )
    .map((row) => inItsPlace(row, existing));
  const ids = new Set(incoming.map((row) => row.id));
  const confirmed = new Set(
    incoming
      .filter((row) => row.clientMessageId && !isUnsent(row))
      .map((row) => `${row.senderId}:${row.clientMessageId}`),
  );
  return [
    ...incoming,
    ...existing.filter(
      (row) =>
        !ids.has(row.id) &&
        !(isUnsent(row) && confirmed.has(`${row.senderId}:${row.clientMessageId}`)),
    ),
  ].sort(newestFirst);
}
