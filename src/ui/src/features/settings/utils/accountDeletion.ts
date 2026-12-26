import { Code, ConnectError } from "@connectrpc/connect";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import {
  AccountDeletionOrganizationOutcome,
  type GetAccountDeletionPreviewResponse,
} from "@uniffy/proto/users/v1/users_pb";
import { decodeErrorReason } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";
import { reauthRefusal, type ReauthRefusal } from "@/features/auth/utils/reauthRefusal";
import { joinNames } from "@/shared/utils/nameList";

export interface DeletionOrganization {
  id: string;
  name: string;
  slug: string;
  /** An owner has to hand the organization over before leaving it. */
  isOwner: boolean;
  otherActiveMemberCount: number;
  /** Its administrators keep what members wrote, so deleting messages and comments does nothing there. */
  authoredContentKept: boolean;
  /** A paid plan ends with the request, and a restore does not bring it back. */
  paidPlanEnds: boolean;
  /** Connections that go on running on the user's own credential; none where the organization goes. */
  integrationConnections: string[];
}

/** What deleting the account would do, with the organizations grouped by what happens to them. */
export interface AccountDeletionPreview {
  /** The membership ends; shared work stays with the organization. */
  leaving: DeletionOrganization[];
  /** The user is the only member and owner, so the organization goes with the account. */
  deleted: DeletionOrganization[];
  /** The user owns it and other people are active, so a new owner comes first. */
  transferRequired: DeletionOrganization[];
  /** Its external directory manages the account, so an administrator removes the user there first. */
  directoryManaged: DeletionOrganization[];
  /** An outcome this build does not know. A destructive flow treats it as a blocker. */
  unrecognized: DeletionOrganization[];
  /** Organizations the user left earlier. A name can appear twice. */
  formerOrganizationNames: string[];
  graceDays: number;
  /** ISO time of the erasure if the request were made now. */
  scheduledFor: string | null;
  secondFactorRequired: boolean;
  passwordSet: boolean;
  lastSystemAdmin: boolean;
}

export function summarizeDeletionPreview(
  response: GetAccountDeletionPreviewResponse,
): AccountDeletionPreview {
  const preview: AccountDeletionPreview = {
    leaving: [],
    deleted: [],
    transferRequired: [],
    directoryManaged: [],
    unrecognized: [],
    formerOrganizationNames: [...response.formerOrganizationNames],
    graceDays: response.graceDays,
    scheduledFor: response.scheduledFor ? timestampDate(response.scheduledFor).toISOString() : null,
    secondFactorRequired: response.secondFactorRequired,
    passwordSet: response.passwordSet,
    lastSystemAdmin: response.lastSystemAdmin,
  };
  for (const organization of response.organizations) {
    const entry: DeletionOrganization = {
      id: organization.organizationId,
      name: organization.name,
      slug: organization.slug,
      isOwner: organization.role === "OWNER",
      otherActiveMemberCount: organization.otherActiveMemberCount,
      authoredContentKept: organization.authoredContentKept,
      paidPlanEnds: organization.paidPlanEnds,
      integrationConnections:
        organization.outcome === AccountDeletionOrganizationOutcome.DELETED
          ? []
          : [...organization.integrationConnections],
    };
    switch (organization.outcome) {
      case AccountDeletionOrganizationOutcome.LEFT:
        preview.leaving.push(entry);
        break;
      case AccountDeletionOrganizationOutcome.DELETED:
        preview.deleted.push(entry);
        break;
      case AccountDeletionOrganizationOutcome.TRANSFER_REQUIRED:
        preview.transferRequired.push(entry);
        break;
      case AccountDeletionOrganizationOutcome.DIRECTORY_MANAGED:
        preview.directoryManaged.push(entry);
        break;
      default:
        preview.unrecognized.push(entry);
    }
  }
  return preview;
}

/** Anything the user has to sort out before the server accepts the request. */
export function isDeletionBlocked(preview: AccountDeletionPreview): boolean {
  return (
    preview.transferRequired.length > 0 ||
    preview.directoryManaged.length > 0 ||
    preview.unrecognized.length > 0 ||
    preview.lastSystemAdmin ||
    !preview.passwordSet
  );
}

/** What to know about one organization beyond the group it is listed in. */
export function organizationNotes(organization: DeletionOrganization): string[] {
  const notes: string[] = [];
  if (organization.paidPlanEnds) {
    notes.push(
      "Its paid plan ends when you confirm. Restoring your account does not bring the plan back.",
    );
  }
  if (organization.authoredContentKept) {
    notes.push("Keeps your messages and comments, whatever you choose below.");
  }
  if (organization.integrationConnections.length > 0) {
    notes.push(
      `Connections that keep working with your own credential until somebody removes them: ${joinNames(organization.integrationConnections)}.`,
    );
  }
  return notes;
}

/** What happens in the organizations the user leaves; the choice is named only where one exists. */
export function leavingDescription(preview: AccountDeletionPreview): string {
  const stays =
    'Shared documents pass to a colleague. Your messages and comments stay and show "Deleted user" as their author';
  return authoredContentChoice(preview).available
    ? `${stays}, unless you choose to delete them below.`
    : `${stays}.`;
}

export interface AuthoredContentChoice {
  /** False when no organization would delete anything, so the choice is not offered. */
  available: boolean;
  description: string;
}

/** What the choice to delete one's messages and comments does across the user's organizations. */
export function authoredContentChoice(preview: AccountDeletionPreview): AuthoredContentChoice {
  const continuing = [
    ...preview.leaving,
    ...preview.transferRequired,
    ...preview.directoryManaged,
    ...preview.unrecognized,
  ];
  const keeping = continuing.filter((organization) => organization.authoredContentKept);
  if (continuing.length === 0) {
    return {
      available: false,
      description: "You are in no organization that stays, so there is nothing to choose here.",
    };
  }
  const names = joinNames(keeping.map((organization) => organization.name));
  if (keeping.length === continuing.length) {
    return {
      available: false,
      description: `This does nothing for you. ${names} ${keeping.length === 1 ? "keeps" : "keep"} what members wrote.`,
    };
  }
  const documents = "Shared documents and projects stay, because other people work in them.";
  return {
    available: true,
    description:
      keeping.length === 0
        ? `${documents} An organization can switch this off until your account is erased.`
        : `${documents} This does nothing in ${names}, where what members wrote is kept.`,
  };
}

/** How the user stops being a member of organizations whose directory manages the account. */
export function directoryWayOut(organizations: DeletionOrganization[]): string {
  const ways =
    "An administrator can remove you, in the directory or in Uniffy. You can also leave yourself under Settings, Organization.";
  const owned = organizations.filter((organization) => organization.isOwner);
  if (owned.length === 0) return ways;
  const names = joinNames(owned.map((organization) => organization.name));
  return `${ways} An owner can do neither, and you own ${names}. Choose a new owner or delete the organization there first.`;
}

/** The tab's organization first: its new owner is picked in place, the others need a switch. */
export function orderTransfers(
  organizations: DeletionOrganization[],
  currentOrganizationId: string | null,
): DeletionOrganization[] {
  return [...organizations].sort(
    (a, b) => Number(b.id === currentOrganizationId) - Number(a.id === currentOrganizationId),
  );
}

export interface DeletionConfirmation {
  password: string;
  code: string;
  typedEmail: string;
}

export function isDeletionConfirmed(
  confirmation: DeletionConfirmation,
  account: { email: string; secondFactorRequired: boolean },
): boolean {
  if (!confirmation.password) return false;
  if (account.secondFactorRequired && !confirmation.code.trim()) return false;
  const typed = confirmation.typedEmail.trim().toLowerCase();
  return typed.length > 0 && typed === account.email.trim().toLowerCase();
}

export interface DeletionRefusal {
  kind:
    | ReauthRefusal["kind"]
    /** The preview is out of date: an organization needs an owner, or another blocker appeared. */
    | "blocked"
    /** No answer arrived, so the account may be scheduled for deletion already. */
    | "unconfirmed"
    | "other";
  message: string | null;
}

const BLOCKING_REASONS = new Set([
  "organization_ownership_blocks_deletion",
  "directory_managed_account",
  "last_system_admin",
  "password_required",
]);

// A call that ran into its deadline, a dropped connection, or a gateway in front of the server.
const UNANSWERED_CODES = new Set([
  Code.DeadlineExceeded,
  Code.Unavailable,
  Code.Canceled,
  Code.Unknown,
]);

/**
 * True unless the server's answer proves that the request changed nothing. A dead session proves
 * nothing: the deletion ends every session, so that is also what a second try after it meets.
 */
export function mayHaveBeenDeleted(error: unknown): boolean {
  if (!(error instanceof ConnectError)) return true;
  return UNANSWERED_CODES.has(error.code) || error.code === Code.Unauthenticated;
}

export function deletionRefusal(
  error: unknown,
  account: { secondFactorRequired: boolean },
): DeletionRefusal {
  const reauth = reauthRefusal(error, account);
  if (reauth) return reauth;
  const reason = decodeErrorReason(error);
  if (reason && BLOCKING_REASONS.has(reason)) return { kind: "blocked", message: null };
  if (mayHaveBeenDeleted(error)) {
    return {
      kind: "unconfirmed",
      message:
        "No answer came back, so your account may already be scheduled for deletion. Sign out and sign in again to find out.",
    };
  }
  const raw = error instanceof Error ? error.message : "";
  return {
    kind: "other",
    message: friendlyErrorMessage(raw) || "Could not delete the account. Try again.",
  };
}
