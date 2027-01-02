import { useCallback, useMemo } from "react";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import {
  buildConversationRows,
  toolResultsByCall,
  withoutAbsorbedResults,
} from "@features/chat/conversationRows";

/** Everything a transcript derives from its messages, newest first. */
export function useConversationRows(allMessages: SerializedMessage[]) {
  const toolResults = useMemo(() => toolResultsByCall(allMessages), [allMessages]);
  const messages = useMemo(() => withoutAbsorbedResults(allMessages), [allMessages]);
  const rows = useMemo(() => buildConversationRows(messages), [messages]);

  const toolResultFor = useCallback(
    (toolCallId: string) => toolResults.get(toolCallId),
    [toolResults],
  );

  // Roots quoted by the caption on a thread reply's channel copy. Built only
  // when such a copy is on screen, so an ordinary channel pays nothing, and
  // holding only the quoted roots keeps it small in one that has many.
  const threadRootContentById = useMemo(() => {
    const wanted = new Set<string>();
    for (const m of messages) {
      if (m.threadReplyContext) wanted.add(m.threadReplyContext.rootMessageId);
    }
    if (wanted.size === 0) return null;
    const map = new Map<string, string>();
    for (const m of messages) {
      if (wanted.has(m.id)) map.set(m.id, m.content);
    }
    return map;
  }, [messages]);

  return { messages, rows, toolResultFor, threadRootContentById };
}
