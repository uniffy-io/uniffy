import type {
  AccountDeletionPreview,
  DeletionOrganization,
} from "@features/you/accountDeletionSerializer";
import { joinNames } from "@shared/lib/joinNames";

export const ERASED_ITEMS = [
  "Your profile and sign-in details",
  "Your private notes, files, projects, tasks and calendars",
  "Your direct conversations with AI assistants",
  "Your settings and your connected calendar accounts",
];

export const KEPT_ITEMS = [
  "Content you shared with an organization. It stays there and shows Deleted user as its author.",
  "Time you logged, with the project it belongs to",
  "Security records, without details that identify you",
];

export const SAVE_FIRST_NOTE =
  "There is no export step. Save what you want to keep before you delete your account.";

export const FORMER_ORGANIZATIONS_NOTE =
  "What you made there stays with them, without your name. That includes your messages, your comments and your private items. Nobody can open the private items.";

export const KEPT_CONNECTIONS_NOTE =
  "You set these up with your own credential. The organization goes on using it after your account is erased, until someone removes the connection. To stop that, withdraw the credential where you created it.";

export type KeptConnection = { name: string; organizationName: string };

export type AuthoredContentChoice = {
  /** False when no organization would delete anything, so there is nothing to choose. */
  offered: boolean;
  note: string;
};

/** The organizations that go on without the person, whatever still has to happen first. */
function continuingOrganizations(preview: AccountDeletionPreview): DeletionOrganization[] {
  return [
    ...preview.leaving,
    ...preview.transferRequired,
    ...preview.directoryManaged,
    ...preview.unrecognized,
  ];
}

/** What the choice to delete one's messages and comments does, or null when it means nothing. */
export function authoredContentChoice(
  preview: AccountDeletionPreview,
): AuthoredContentChoice | null {
  const continuing = continuingOrganizations(preview);
  if (continuing.length === 0) return null;
  const keeping = continuing.filter((organization) => organization.authoredContentKept);
  const names = joinNames(keeping.map((organization) => organization.name));
  const keep = keeping.length === 1 ? "keeps" : "keep";
  if (keeping.length === continuing.length) {
    return {
      offered: false,
      note: `${names} ${keep} the messages and comments of its members. Yours stay and show Deleted user as their author. If one should not stay, delete it before you delete your account.`,
    };
  }
  const base =
    "Shared documents and projects stay, because other people work in them. An organization can still decide to keep messages and comments until your account is erased.";
  return {
    offered: true,
    note: keeping.length > 0 ? `This does nothing in ${names}. ${base}` : base,
  };
}

export function leavingNote(preview: AccountDeletionPreview): string {
  const stays =
    "Shared documents pass to a colleague. Your messages and comments stay and show Deleted user as their author";
  return authoredContentChoice(preview)?.offered
    ? `${stays}, unless you choose below to delete them.`
    : `${stays}.`;
}

/** How the person stops being a member of an organization whose directory manages the account. */
export function directoryNotice({ name, isOwner }: DeletionOrganization): string {
  const wayOut = isOwner
    ? "You own it, so it needs a new owner first. Open it in a browser to choose one. Then ask an administrator to remove you."
    : "Ask an administrator to remove you, in the directory or in Uniffy.";
  return `${name} manages its members through an external directory. ${wayOut} Once you are no longer a member, you can delete your account here. What you made there then stays with the organization, without your name.`;
}

export function keptConnections(preview: AccountDeletionPreview): KeptConnection[] {
  return continuingOrganizations(preview).flatMap((organization) =>
    organization.integrationConnections.map((name) => ({
      name,
      organizationName: organization.name,
    })),
  );
}

/** The plan ends with the request, while the organization itself waits for the erasure date. */
export function paidPlanNote(
  organization: DeletionOrganization,
  preview: AccountDeletionPreview,
): string | null {
  if (!organization.paidPlanEnds) return null;
  const ends = "Its paid plan ends as soon as you confirm.";
  return preview.graceDays > 0
    ? `${ends} Restoring your account does not bring the plan back.`
    : ends;
}
