import { useCallback, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import type { ShownText } from "@shared/mentions/shownText";
import { chatApi } from "@features/chat/chatApi";
import { typingKey, type TypingEntry } from "@features/chat/useChatStream";

const REPEAT_MS = 3000;

/** The people who are typing, and what tells them that this person does. */
export function useTyping(channelId: string, isSelfDm: boolean) {
  const { user, organizationId } = useAuth();
  // Typing entries are patched into this cache by the chat stream provider;
  // the query only subscribes, it never fetches.
  const typingQuery = useQuery<TypingEntry[]>({
    queryKey: typingKey(organizationId ?? "", channelId),
    queryFn: () => [],
    enabled: false,
    staleTime: Infinity,
  });

  const lastTypingSentRef = useRef(0);
  const tellTyping = useCallback(
    (shown: ShownText) => {
      // Nobody else is in a self conversation to watch the owner type.
      if (!shown.text || !organizationId || isSelfDm) return;
      const now = Date.now();
      if (now - lastTypingSentRef.current < REPEAT_MS) return;
      lastTypingSentRef.current = now;
      chatApi.setTyping({ organizationId, channelId }).catch(() => {});
    },
    [organizationId, channelId, isSelfDm],
  );

  // Agents surface through the running-agents row, not the human typing text.
  const typing = useMemo(
    () => (typingQuery.data ?? []).filter((entry) => !entry.isAgent && entry.id !== user?.id),
    [typingQuery.data, user?.id],
  );
  return { typing, tellTyping };
}
