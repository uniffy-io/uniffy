/** Singleton streaming connections for the authenticated session — mount once under ProtectedRoute to avoid duplicate Valkey connections on every nav. */

import { useEffect } from "react";
import { useAppSelector } from "@/app/hooks";
import { renewPushRegistration } from "@/features/notifications/utils/pushRegistration";
import { useNotificationStream } from "@/features/notifications/hooks/useNotificationStream";
import { usePushNotificationClick } from "@/features/notifications/hooks/usePushNotificationClick";
import { usePresenceHeartbeat } from "@/features/presence/hooks/usePresenceHeartbeat";
import { ChatStreamProvider } from "@/features/chat/components/ChatStreamProvider";

const PUSH_RETRY_MS = 10_000;

export function StreamingProvider() {
  const userId = useAppSelector((state) => state.auth.user?.id);
  const sessionId = useAppSelector((state) => state.auth.currentSessionId);
  const pushWanted = useAppSelector(
    (state) => state.settings.effectiveSettings?.notifications.browserEnabled,
  );
  useEffect(() => {
    if (!userId || !sessionId || pushWanted === undefined) return;
    // The server sends nothing to this browser until it is registered for the session.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const renew = (retryMs: number) =>
      renewPushRegistration(userId, pushWanted).catch((error) => {
        console.warn("[notifications] push registration failed", error);
        if (!ended) timer = setTimeout(() => void renew(retryMs * 2), retryMs);
      });
    void renew(PUSH_RETRY_MS);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [userId, sessionId, pushWanted]);
  useNotificationStream();
  usePushNotificationClick();
  usePresenceHeartbeat();
  return <ChatStreamProvider />;
}
