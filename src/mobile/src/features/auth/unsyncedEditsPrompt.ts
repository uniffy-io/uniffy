import { Alert } from "react-native";
import type { ListMyOrganizationsResponse } from "@uniffy/proto/organizations/v1/organizations_pb";
import { queryClient } from "@core/api/queryClient";
import { authApi } from "@core/auth/authApi";
import type { UnsyncedEdits } from "@core/auth/sessionEvents";
import type { useAuth } from "@core/providers/AuthContext";
import {
  toOrganizationSummaries,
  type OrganizationSummary,
} from "@features/auth/organizationSerializer";
import { describeUnsynced, type UnsyncedEditsWording } from "@features/auth/unsyncedEdits";
import { MY_ORGANIZATIONS_QUERY_KEY } from "@features/auth/useMyOrganizations";
import { userFacingError } from "@shared/lib/userFacingError";

const SWITCH_FAILED_MESSAGE = "Try again.";
// Names are a courtesy. Offline, the prompt goes out without them rather than waiting on a request.
const ORGANIZATION_NAMES_WAIT_MS = 3_000;

type Choice = "cancel" | "discard" | "switch";

/** The organizations the prompt names, or null when the list cannot be loaded in time. */
async function memberOrganizations(): Promise<OrganizationSummary[] | null> {
  const cached = queryClient.getQueryData<ListMyOrganizationsResponse>(MY_ORGANIZATIONS_QUERY_KEY);
  if (cached) return toOrganizationSummaries(cached);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fetched = queryClient
    .fetchQuery({
      queryKey: MY_ORGANIZATIONS_QUERY_KEY,
      queryFn: authApi.listMyOrganizations,
      retry: false,
      // A paused query would hold the prompt until the device is back online.
      networkMode: "always",
    })
    .then(toOrganizationSummaries, () => null);
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ORGANIZATION_NAMES_WAIT_MS);
  });
  return Promise.race([fetched, late]).finally(() => clearTimeout(timer));
}

function ask(
  title: string,
  message: string,
  switchLabel: string | null,
  discardLabel: string,
): Promise<Choice> {
  return new Promise((resolve) =>
    Alert.alert(
      title,
      message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve("cancel") },
        ...(switchLabel ? [{ text: switchLabel, onPress: () => resolve("switch" as const) }] : []),
        { text: discardLabel, style: "destructive" as const, onPress: () => resolve("discard") },
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    ),
  );
}

type Auth = ReturnType<typeof useAuth>;

/**
 * Asks before an action deletes edits only this device holds. The prompt names the organizations
 * that hold them and offers to switch to one, where they finish saving. Resolves true only when
 * the person chose to discard them; switching abandons the action.
 */
export async function confirmDiscardUnsyncedEdits({
  edits,
  currentOrganizationId,
  selectOrganization,
  wording,
}: {
  /** Names nothing when the check failed and could not tell. */
  edits: UnsyncedEdits;
  currentOrganizationId: Auth["organizationId"];
  selectOrganization: Auth["selectOrganization"];
  wording: UnsyncedEditsWording;
}): Promise<boolean> {
  const isKnown = edits.organizationIds.length > 0 || edits.keptTexts.length > 0;
  const organizations = isKnown ? await memberOrganizations() : null;
  const { title, message, switchTarget } = describeUnsynced(
    edits,
    organizations,
    currentOrganizationId,
    wording,
  );
  const choice = await ask(
    title,
    message,
    switchTarget ? `Switch to ${switchTarget.name}` : null,
    wording.discardLabel,
  );
  if (choice === "switch" && switchTarget) {
    await selectOrganization(switchTarget.slug, switchTarget.id).catch((err: unknown) =>
      Alert.alert("Could not switch organization", userFacingError(err, SWITCH_FAILED_MESSAGE)),
    );
    return false;
  }
  return choice === "discard";
}
