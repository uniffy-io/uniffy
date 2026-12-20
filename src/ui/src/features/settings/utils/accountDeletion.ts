import { Code, ConnectError } from "@connectrpc/connect";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import {
  AccountDeletionOrganizationOutcome,
  type GetAccountDeletionPreviewResponse,
} from "@uniffy/proto/users/v1/users_pb";
import { decodeErrorReason } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";

export interface DeletionOrganization {
  id: string;
  name: string;
  slug: string;
  otherActiveMemberCount: number;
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
      otherActiveMemberCount: organization.otherActiveMemberCount,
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

export type DeletionRefusalKind =
  /** Wrong password or code. The session is still valid, so the user tries again in place. */
  | "credentials"
  | "second-factor-required"
  | "throttled"
  /** The preview is out of date: an organization needs an owner, or another blocker appeared. */
  | "blocked"
  /** The session itself ended; the transport is already taking the tab to sign-in. */
  | "signed-out"
  | "other";

export interface DeletionRefusal {
  kind: DeletionRefusalKind;
  message: string | null;
}

const BLOCKING_REASONS = new Set([
  "organization_ownership_blocks_deletion",
  "directory_managed_account",
  "last_system_admin",
  "password_required",
]);

export function deletionRefusal(
  error: unknown,
  account: { secondFactorRequired: boolean },
): DeletionRefusal {
  if (error instanceof ConnectError) {
    const reason = decodeErrorReason(error);
    if (error.code === Code.PermissionDenied && reason === "reauth_failed") {
      return {
        kind: "credentials",
        message: account.secondFactorRequired
          ? "The password or verification code is incorrect."
          : "That password is incorrect.",
      };
    }
    if (reason === "second_factor_required") {
      return {
        kind: "second-factor-required",
        message: "Enter a verification code to continue.",
      };
    }
    if (reason && BLOCKING_REASONS.has(reason)) {
      return { kind: "blocked", message: null };
    }
    if (error.code === Code.ResourceExhausted) {
      return {
        kind: "throttled",
        message: "Too many attempts. Wait a few minutes and try again.",
      };
    }
    if (error.code === Code.Unauthenticated) {
      return { kind: "signed-out", message: null };
    }
  }
  const raw = error instanceof Error ? error.message : "";
  return {
    kind: "other",
    message: friendlyErrorMessage(raw) || "Could not delete the account. Try again.",
  };
}
