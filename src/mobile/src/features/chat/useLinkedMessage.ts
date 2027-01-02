import { useEffect, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { useAuth } from "@core/providers/AuthContext";
import { chatApi } from "@features/chat/chatApi";

/** Where a visit to a conversation lands. `key` is another one for each landing. */
type Landing = { key: string; target: string | null; ready: boolean };

/**
 * Lets a conversation open at the message its link names, in place of the first unread one. The
 * param is used once, so a later return to the page is an ordinary visit. A reply opens its thread.
 */
export function useLinkedMessage(
  channelId: string,
  visit: Landing,
): Landing & { opening: boolean } {
  const { organizationId } = useAuth();
  const { message } = useLocalSearchParams<{ message?: string }>();
  const [linked, setLinked] = useState<{ visit: string; target: string; turn: number } | null>(
    null,
  );
  const { key, ready } = visit;

  useEffect(() => {
    if (!message || !ready || !organizationId) return;
    let left = false;
    const open = (threadId?: string) => {
      if (left) return;
      if (threadId) {
        router.replace(
          `/chat/thread/${threadId}?channelId=${channelId}&message=${message}` as never,
        );
        return;
      }
      setLinked((last) => ({ visit: key, target: message, turn: (last?.turn ?? 0) + 1 }));
      router.setParams({ message: undefined });
    };
    chatApi.getMessage({ organizationId, channelId, messageId: message }).then(
      (response) => open(response.message?.rootId),
      // The page then shows what it can load, as for every other visit.
      () => open(),
    );
    return () => {
      left = true;
    };
  }, [message, ready, organizationId, channelId, key]);

  const at = linked?.visit === key ? linked : null;
  const opening = !!message && at?.target !== message;
  return at
    ? { key: `${key}:${at.turn}`, target: at.target, ready, opening }
    : { ...visit, ready: ready && !message, opening };
}
