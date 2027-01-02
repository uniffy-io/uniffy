import { Alert } from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authApi } from "@core/auth/authApi";
import { keepStorageKeys } from "@core/auth/storageKey";
import { useAuth } from "@core/providers/AuthContext";
import { formatRelativeTime } from "@shared/lib/dateFormatting";
import { userFacingError } from "@shared/lib/userFacingError";

export function useSessions() {
  const queryClient = useQueryClient();
  const { isAuthenticated, user } = useAuth();

  const query = useQuery({
    queryKey: ["sessions"],
    enabled: isAuthenticated,
    queryFn: async () => {
      const response = await authApi.listSessions();
      return response.sessions.map((s) => ({
        ...s,
        lastActivityFormatted: formatRelativeTime(s.lastActivity),
      }));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (sessionId: string) => authApi.revokeSession(sessionId),
    onError: (error) =>
      Alert.alert("Could not sign out this device", userFacingError(error, "Try again.")),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  const revokeOthersMutation = useMutation({
    // The server replaces the storage seed with it, so this phone takes the new one over.
    mutationFn: async () => {
      if (!user) throw new Error("Sign in to sign out other devices");
      await keepStorageKeys(
        user.id,
        async () => (await authApi.revokeOtherSessions()).newCacheKeySeed,
      );
    },
    onError: (error) =>
      Alert.alert("Could not sign out your other devices", userFacingError(error, "Try again.")),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["sessions"] });
    },
  });

  return {
    sessions: query.data ?? [],
    loaded: query.data !== undefined,
    failed: query.isError,
    fetching: query.isFetching,
    refetch: query.refetch,
    revokeSession: revokeMutation.mutate,
    revokingId: revokeMutation.isPending ? revokeMutation.variables : null,
    revokeOtherSessions: revokeOthersMutation.mutate,
    isRevokingOthers: revokeOthersMutation.isPending,
  };
}
