import { Alert } from "react-native";
import type { ListMyOrganizationsResponse } from "@uniffy/proto/organizations/v1/organizations_pb";
import { queryClient } from "@core/api/queryClient";
import { authApi } from "@core/auth/authApi";
import type { useAuth } from "@core/providers/AuthContext";
import {
  toOrganizationSummaries,
  type OrganizationSummary,
} from "@features/auth/organizationSerializer";
import { MY_ORGANIZATIONS_QUERY_KEY } from "@features/auth/useMyOrganizations";
import { userFacingError } from "@shared/lib/userFacingError";

const SWITCH_FAILED_MESSAGE = "Could not switch to that organization. Try again.";
// Names are a courtesy. Offline, the prompt goes out without them rather than waiting on a request.
const ORGANIZATION_NAMES_WAIT_MS = 3_000;

/** How the prompt words the action that would delete the edits. */
export type UnsyncedEditsWording = {
  /** A full sentence, such as "Signing out deletes them." */
  consequence: string;
  /** Completes "Open Acme to finish saving them, or ...". */
  alternative: string;
  discardLabel: string;
};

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

function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Names where the edits wait, so the user can open that organization and let them save instead
 * of deleting them. An organization the user no longer belongs to cannot be named or opened.
 */
function describeUnsynced(
  organizationIds: readonly string[],
  organizations: OrganizationSummary[] | null,
  currentOrganizationId: string | null,
  wording: UnsyncedEditsWording,
): { message: string; switchTarget: OrganizationSummary | null } {
  const generic = `Some edits on this device are not saved yet. ${wording.consequence}`;
  if (!organizationIds.length || !organizations) return { message: generic, switchTarget: null };
  const known = organizations.filter((org) => organizationIds.includes(org.id));
  const unknown = organizationIds.length - known.length;
  const names = known.map((org) => org.name);
  if (unknown === 1) names.push("an organization you no longer belong to");
  else if (unknown > 1) names.push(`${unknown} organizations you no longer belong to`);
  const switchTarget =
    known.find((org) => org.id !== currentOrganizationId && !org.suspended) ?? null;
  const advice = switchTarget
    ? `Open ${switchTarget.name} to finish saving them, or ${wording.alternative}.`
    : wording.consequence;
  return { message: `Edits in ${joinNames(names)} are not saved yet. ${advice}`, switchTarget };
}

function ask(message: string, switchLabel: string | null, discardLabel: string): Promise<Choice> {
  return new Promise((resolve) =>
    Alert.alert(
      "Unsaved edits",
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
  organizationIds,
  currentOrganizationId,
  selectOrganization,
  wording,
}: {
  /** Empty when the check failed and could not tell which organizations hold edits. */
  organizationIds: readonly string[];
  currentOrganizationId: Auth["organizationId"];
  selectOrganization: Auth["selectOrganization"];
  wording: UnsyncedEditsWording;
}): Promise<boolean> {
  const organizations = organizationIds.length ? await memberOrganizations() : null;
  const { message, switchTarget } = describeUnsynced(
    organizationIds,
    organizations,
    currentOrganizationId,
    wording,
  );
  const choice = await ask(
    message,
    switchTarget ? `Switch to ${switchTarget.name}` : null,
    wording.discardLabel,
  );
  if (choice === "switch" && switchTarget) {
    await selectOrganization(switchTarget.slug, switchTarget.id).catch((err: unknown) =>
      Alert.alert("Switch failed", userFacingError(err, SWITCH_FAILED_MESSAGE)),
    );
    return false;
  }
  return choice === "discard";
}
