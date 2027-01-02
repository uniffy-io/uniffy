import { useEffect } from "react";
import { useAuth } from "@core/providers/AuthContext";
import {
  useDocSession,
  type DocSessionState,
  type UseDocSessionOptions,
} from "@shared/realtime/useDocSession";

/**
 * Realtime session of one document that tells the others who this person is. No color travels on
 * the wire: every client derives paint from the name, so a person looks the same on every surface.
 */
export function useNamedSession(options: UseDocSessionOptions): DocSessionState {
  const { user } = useAuth();
  const state = useDocSession(options);

  const session = state.session;
  const userId = user?.id ?? null;
  const userName = user?.fullName || user?.username || "Anonymous";
  const avatarUrl = user?.avatarUrl || null;

  useEffect(() => {
    if (!session) return;
    session.awareness.setLocalStateField("user", {
      id: userId,
      name: userName,
      avatarUrl,
      hasAvatar: !!avatarUrl,
    });
  }, [session, userId, userName, avatarUrl]);

  return state;
}
