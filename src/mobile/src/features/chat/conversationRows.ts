import type { SerializedMessage } from "@features/chat/chatSerializer";

const GROUP_WINDOW_SECONDS = 300;

/** One row of a transcript: a message, or a folded run of one agent's tool calls. */
export type ConversationRow = {
  message: SerializedMessage;
  /** Consecutive tool calls of one agent, oldest first, drawn as one pane. */
  toolRun?: SerializedMessage[];
  /** First message of its day, so the day is named above it. */
  startsDay: boolean;
  /** Opens a run of messages by one sender, and carries the name and the time. */
  startsGroup: boolean;
  endsGroup: boolean;
};

/** The row that holds a message, also one inside of a folded run. -1 when none does. */
export function rowIndexOf(rows: readonly ConversationRow[], messageId: string): number {
  return rows.findIndex(
    (row) =>
      row.message.id === messageId || row.toolRun?.some((message) => message.id === messageId),
  );
}

function isAgentToolCall(message: SerializedMessage): boolean {
  return message.senderType === "AGENT" && message.metadata?.kind === "tool_call";
}

function isAgentToolResult(message: SerializedMessage): boolean {
  return message.senderType === "AGENT" && message.metadata?.kind === "tool_result";
}

export function isSameDay(aSeconds: number, bSeconds: number): boolean {
  return new Date(aSeconds * 1000).toDateString() === new Date(bSeconds * 1000).toDateString();
}

/** An unsent message can be older than the sent ones above it, and no day starts there. */
function startsDayAfter(older: SerializedMessage, message: SerializedMessage): boolean {
  return (
    message.createdAtSeconds > older.createdAtSeconds &&
    !isSameDay(message.createdAtSeconds, older.createdAtSeconds)
  );
}

function continues(newer: SerializedMessage, older: SerializedMessage): boolean {
  return (
    newer.senderId === older.senderId &&
    newer.senderType === older.senderType &&
    isSameDay(newer.createdAtSeconds, older.createdAtSeconds) &&
    newer.createdAtSeconds - older.createdAtSeconds <= GROUP_WINDOW_SECONDS
  );
}

export function dayLabel(seconds: number): string {
  const date = new Date(seconds * 1000);
  const now = new Date();
  if (isSameDay(seconds, now.getTime() / 1000)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(seconds, yesterday.getTime() / 1000)) return "Yesterday";
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/**
 * Tool results show inside the card of their call. A result stays a row of its own only while its
 * call is not among the messages.
 */
export function withoutAbsorbedResults(messages: SerializedMessage[]): SerializedMessage[] {
  const callIds = new Set(
    messages.filter(isAgentToolCall).map((message) => message.metadata.tool_call_id),
  );
  return messages.filter(
    (message) =>
      !(
        isAgentToolResult(message) &&
        message.metadata.tool_call_id &&
        callIds.has(message.metadata.tool_call_id)
      ),
  );
}

export function toolResultsByCall(messages: SerializedMessage[]): Map<string, SerializedMessage> {
  const map = new Map<string, SerializedMessage>();
  for (const message of messages) {
    const callId = message.metadata?.tool_call_id;
    if (callId && isAgentToolResult(message)) map.set(callId, message);
  }
  return map;
}

/**
 * Rows for an inverted list, newest first like the messages. A run of tool calls hangs on its
 * oldest message, whose header is on top of the run.
 */
export function buildConversationRows(messages: SerializedMessage[]): ConversationRow[] {
  const items: Pick<ConversationRow, "message" | "toolRun">[] = [];
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!isAgentToolCall(message)) {
      items.push({ message });
      continue;
    }
    let oldest = i;
    while (
      oldest + 1 < messages.length &&
      isAgentToolCall(messages[oldest + 1]) &&
      messages[oldest + 1].senderId === message.senderId
    ) {
      oldest++;
    }
    items.push({ message: messages[oldest], toolRun: messages.slice(i, oldest + 1).reverse() });
    i = oldest;
  }
  return items.map((item, index) => {
    const older = items[index + 1]?.message;
    const newer = items[index - 1]?.message;
    return {
      ...item,
      startsDay: !older || startsDayAfter(older, item.message),
      startsGroup: !older || !continues(item.message, older),
      endsGroup: !newer || !continues(newer, item.message),
    };
  });
}

/** Replies of a thread, newest first, and the message they answer as the last row. */
export function buildThreadRows(
  root: SerializedMessage | null,
  replies: SerializedMessage[],
): ConversationRow[] {
  const rows = buildConversationRows(replies);
  if (!root) return rows;
  const first = rows.at(-1);
  if (first) first.startsDay = startsDayAfter(root, first.message);
  return [...rows, { message: root, startsDay: true, startsGroup: true, endsGroup: true }];
}
