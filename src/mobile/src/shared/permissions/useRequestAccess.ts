import { useMutation } from "@tanstack/react-query";
import { RequestAccessOutcome } from "@uniffy/proto/permissions/v1/permissions_pb";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { mentionStates } from "@shared/mentions/mentionStore";
import { permissionsApi } from "@shared/permissions/permissionsApi";

/** Asks the owner of an item to open it. Every mention of it shows the answer. */
export function useRequestAccess() {
  const { organizationId } = useAuth();
  return useMutation({
    mutationFn: (urn: string) =>
      permissionsApi.requestAccess({ organizationId: organizationId!, requestedUrn: urn }),
    onSuccess: ({ outcome, canRequestAgainAt }, urn) => {
      if (outcome === RequestAccessOutcome.ALREADY_ACCESSIBLE) {
        mentionStates.askAbout(urn);
      } else if (outcome === RequestAccessOutcome.COOLDOWN) {
        mentionStates.requested(urn, {
          state: "denied",
          askAgainAt: canRequestAgainAt && Number(canRequestAgainAt.seconds),
        });
      } else {
        mentionStates.requested(urn, { state: "pending" });
      }
    },
    onError: alertFailure("Could not ask for access", "Your request was not sent."),
  });
}
