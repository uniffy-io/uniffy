import { useCallback, useEffect, useState } from "react";
import { useFocusEffect } from "expo-router";
import { useAuth } from "@core/providers/AuthContext";
import { useUnreadCounts } from "@features/chat/useChat";

/** The first unread message as it was when the person came in. Each return to the page is a new visit. */
export function useUnreadEntry(channelId: string) {
  const { user, organizationId } = useAuth();
  const unread = useUnreadCounts().data;
  const [visit, setVisit] = useState(0);
  const key = `${organizationId ?? ""}:${user?.id ?? ""}:${channelId}:${visit}`;
  const [entry, setEntry] = useState<{ key: string; target: string | null } | null>(null);
  useEffect(() => {
    if (!organizationId || !unread || entry?.key === key) return;
    const channel = unread[channelId];
    // Later counts belong to messages that arrive while the page is open.
    // eslint-disable-next-line react/react-compiler
    setEntry({ key, target: channel?.unread ? (channel.firstUnreadMessageId ?? null) : null });
  }, [organizationId, channelId, key, entry?.key, unread]);
  useFocusEffect(useCallback(() => setVisit((current) => current + 1), []));
  const ready = entry?.key === key;
  return {
    key,
    target: ready ? entry.target : null,
    ready,
    unreadCount: unread?.[channelId]?.unread ?? 0,
  };
}
