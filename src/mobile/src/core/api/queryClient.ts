import { MutationCache } from "@tanstack/react-query";
import { AppQueryClient } from "@core/api/appQueryClient";
import { FAILS_OFFLINE, refuseOffline } from "@core/api/offline";

export const queryClient = new AppQueryClient({
  mutationCache: new MutationCache({ onMutate: refuseOffline }),
  defaultOptions: {
    mutations: { networkMode: FAILS_OFFLINE },
    queries: {
      retry: 1,
      staleTime: 30_000,
      // Meaningful because connectivity.ts feeds focusManager from AppState:
      // foregrounding refetches whatever went stale while backgrounded.
      refetchOnWindowFocus: true,
    },
  },
});
