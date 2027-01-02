import type { KeptText, UnsyncedEdits } from "@core/auth/sessionEvents";
import type { OrganizationSummary } from "@features/auth/organizationSerializer";
import { joinNames } from "@shared/lib/joinNames";

/** How the prompt words the action that would delete the edits. */
export type UnsyncedEditsWording = {
  /** Starts a sentence that goes on with "deletes", such as "Signing out". */
  action: string;
  /** Completes "Open Acme to finish saving them, or ...". */
  alternative: string;
  discardLabel: string;
};

const counted = (texts: readonly KeptText[], kind: KeptText["kind"], one: string, many: string) => {
  const count = texts.filter((text) => text.kind === kind).length;
  return count === 0 ? [] : [count === 1 ? one : `${count} ${many}`];
};

/** "a new note that was never created", "2 descriptions that were never saved". */
export function keptTextWords(texts: readonly KeptText[]): string {
  return joinNames([
    ...counted(
      texts,
      "note",
      "a new note that was never created",
      "new notes that were never created",
    ),
    ...counted(
      texts,
      "description",
      "a description that was never saved",
      "descriptions that were never saved",
    ),
  ]);
}

/**
 * Names where the edits wait, so the user can open that organization and let them save instead
 * of deleting them. An organization the user no longer belongs to cannot be named or opened. A text
 * that its person never saved saves nowhere by itself, so the prompt says what it is.
 */
export function describeUnsynced(
  { organizationIds, keptTexts }: UnsyncedEdits,
  organizations: OrganizationSummary[] | null,
  currentOrganizationId: string | null,
  { action, alternative }: UnsyncedEditsWording,
): { title: string; message: string; switchTarget: OrganizationSummary | null } {
  const kept = keptTextWords(keptTexts);
  if (!organizationIds.length && kept) {
    const elsewhere = (organizations ?? []).filter(
      ({ id }) =>
        id !== currentOrganizationId &&
        keptTexts.some(({ organizationId }) => organizationId === id),
    );
    const where = elsewhere.length > 0 ? ` in ${joinNames(elsewhere.map(({ name }) => name))}` : "";
    return {
      title: "Unsaved text",
      message: `${action} deletes ${kept}${where}.`,
      switchTarget: null,
    };
  }
  const title = "Unsaved edits";
  const consequence = `${action} deletes them.`;
  const also = kept ? ` ${action} also deletes ${kept}.` : "";
  if (!organizationIds.length || !organizations) {
    const message = `Some edits on this device are not saved yet. ${consequence}${also}`;
    return { title, message, switchTarget: null };
  }
  const known = organizations.filter((org) => organizationIds.includes(org.id));
  const unknown = organizationIds.length - known.length;
  const names = known.map((org) => org.name);
  if (unknown === 1) names.push("an organization you no longer belong to");
  else if (unknown > 1) names.push(`${unknown} organizations you no longer belong to`);
  const switchTarget =
    known.find((org) => org.id !== currentOrganizationId && !org.suspended) ?? null;
  const advice = switchTarget
    ? `Open ${switchTarget.name} to finish saving them, or ${alternative}.`
    : consequence;
  const message = `Edits in ${joinNames(names)} are not saved yet. ${advice}${also}`;
  return { title, message, switchTarget };
}
