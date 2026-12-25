import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@core/api/errorInfo";
import { authoredContentChoice } from "@features/you/accountDeletionReview";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
  OwnerCandidateList,
} from "@features/you/accountDeletionSerializer";
import { userFacingError } from "@shared/lib/userFacingError";
import { formatDeadline } from "@shared/lib/zonedTime";

export type SecondFactorMethod = "totp" | "recovery_code";

export type DeletionBlocker =
  | { kind: "transfer_required"; organization: DeletionOrganization }
  | { kind: "directory_managed"; organization: DeletionOrganization }
  | { kind: "unrecognized"; organization: DeletionOrganization }
  | { kind: "last_system_admin" }
  | { kind: "password_required" };

export type DeletionForm = {
  password: string;
  secondFactorCode: string;
  secondFactorMethod: SecondFactorMethod;
  confirmEmail: string;
  deleteAuthoredContent: boolean;
};

export type DeletionRefusal = {
  message: string;
  /** The preview no longer matches the server, so it is loaded again. */
  previewStale: boolean;
};

export const EMPTY_DELETION_FORM: DeletionForm = {
  password: "",
  secondFactorCode: "",
  secondFactorMethod: "totp",
  confirmEmail: "",
  deleteAuthoredContent: false,
};

const TOTP_CODE_LENGTH = 6;
const RECOVERY_CODE_MIN_LENGTH = 8;

const DELETE_FAILED_MESSAGE = "Could not delete your account. Try again.";

/** Everything that must be resolved before the server accepts the request. */
export function deletionBlockers(preview: AccountDeletionPreview): DeletionBlocker[] {
  const blockers: DeletionBlocker[] = [
    ...preview.directoryManaged.map((organization): DeletionBlocker => ({
      kind: "directory_managed",
      organization,
    })),
    ...preview.transferRequired.map((organization): DeletionBlocker => ({
      kind: "transfer_required",
      organization,
    })),
    ...preview.unrecognized.map((organization): DeletionBlocker => ({
      kind: "unrecognized",
      organization,
    })),
  ];
  if (preview.lastSystemAdmin) blockers.push({ kind: "last_system_admin" });
  if (!preview.passwordSet) blockers.push({ kind: "password_required" });
  return blockers;
}

export function emailMatches(typed: string, accountEmail: string): boolean {
  const expected = accountEmail.trim().toLowerCase();
  return expected.length > 0 && typed.trim().toLowerCase() === expected;
}

/** True once the typed text can no longer become the account's address, so a hint can say so
 * without flagging every keystroke on the way there. */
export function emailDiverges(typed: string, accountEmail: string): boolean {
  const entered = typed.trim().toLowerCase();
  return entered.length > 0 && !accountEmail.trim().toLowerCase().startsWith(entered);
}

export function secondFactorCodeComplete(code: string, method: SecondFactorMethod): boolean {
  const minLength = method === "totp" ? TOTP_CODE_LENGTH : RECOVERY_CODE_MIN_LENGTH;
  return code.trim().length >= minLength;
}

export function canSubmitDeletion({
  preview,
  accountEmail,
  form,
}: {
  preview: AccountDeletionPreview;
  accountEmail: string;
  form: DeletionForm;
}): boolean {
  if (deletionBlockers(preview).length > 0) return false;
  if (form.password.length === 0) return false;
  if (
    preview.secondFactorRequired &&
    !secondFactorCodeComplete(form.secondFactorCode, form.secondFactorMethod)
  ) {
    return false;
  }
  return emailMatches(form.confirmEmail, accountEmail);
}

export function toDeleteAccountRequest(form: DeletionForm, preview: AccountDeletionPreview) {
  return {
    password: form.password,
    ...(preview.secondFactorRequired
      ? {
          secondFactorCode: form.secondFactorCode.trim(),
          secondFactorMethod: form.secondFactorMethod,
        }
      : {}),
    // The preview may have reloaded since the choice was made and no longer offer it.
    deleteAuthoredContent:
      form.deleteAuthoredContent && (authoredContentChoice(preview)?.offered ?? false),
  };
}

/** Says when the account goes. Without a grace period there is nothing to restore. */
export function erasureSummary(preview: AccountDeletionPreview): string {
  if (preview.graceDays <= 0 || !preview.scheduledFor) {
    return "Your account will be erased within the hour. This cannot be undone.";
  }
  return `If you delete your account now, it will be erased on ${formatDeadline(preview.scheduledFor)}. Until then, you can sign in and restore it.`;
}

/** What the sign-in screen shows once the request went through and the session is gone. */
export function deletionScheduledNotice(scheduledFor: Date | null, graceDays: number): string {
  if (graceDays <= 0 || !scheduledFor) {
    return "Your account is being deleted. This cannot be undone.";
  }
  return `Your account is scheduled for deletion on ${formatDeadline(scheduledFor)}. Sign in before then to restore it.`;
}

const IMMEDIATE_NOTICE_MS = 24 * 60 * 60 * 1000;

/** The notice stays until the erasure date; a deletion without one is told for a day. */
export function noticeShownUntil(
  scheduledFor: Date | null,
  graceDays: number,
  now: Date = new Date(),
): Date {
  if (graceDays > 0 && scheduledFor && scheduledFor > now) return scheduledFor;
  return new Date(now.getTime() + IMMEDIATE_NOTICE_MS);
}

export const DELETION_UNSUPPORTED_MESSAGE =
  "This Uniffy server does not support deleting an account yet. Ask the people who run it to update it or to delete your account.";

/** The server predates account deletion, so trying again cannot help. */
export function deletionUnsupported(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.Unimplemented;
}

/** What the sign-in screen shows when the device cannot tell what became of the request. */
export function deletionUnconfirmedNotice(graceDays: number): string {
  const unknown =
    "The request to delete your account may have gone through, but no answer arrived. Sign in to find out.";
  return graceDays > 0
    ? `${unknown} If the account is scheduled for deletion, you can restore it there.`
    : `${unknown} If that no longer works, the account is being deleted.`;
}

/** Shown in place while the session still seems to work. */
export const DELETION_UNCONFIRMED_MESSAGE =
  "No answer arrived, so your account may already be scheduled for deletion. Sign out and sign in again to find out, or try again.";

// A deadline, a dropped connection, or a gateway in front of the server.
const UNANSWERED_CODES = new Set([
  Code.Canceled,
  Code.DeadlineExceeded,
  Code.Unavailable,
  Code.Unknown,
]);

/**
 * True unless the answer proves that nothing changed. A dead session proves nothing: a deletion
 * ends every session, so that is what a second try after a lost answer meets.
 */
export function deletionUnconfirmed(error: unknown): boolean {
  if (!(error instanceof ConnectError)) return true;
  if (decodeErrorReason(error) !== null) return false;
  return UNANSWERED_CODES.has(error.code) || error.code === Code.Unauthenticated;
}

export function describeDeletionRefusal(
  error: unknown,
  { secondFactorRequired }: { secondFactorRequired: boolean },
): DeletionRefusal {
  switch (decodeErrorReason(error)) {
    case "reauth_failed":
      return {
        message: secondFactorRequired
          ? "The password or verification code is incorrect. Each code works only once."
          : "The password is incorrect.",
        previewStale: false,
      };
    case "second_factor_required":
      return { message: "Enter a verification code to continue.", previewStale: true };
    case "password_required":
      return {
        message: "This account has no password. Set one before deleting it.",
        previewStale: true,
      };
    case "organization_ownership_blocks_deletion":
      return {
        message: "Choose a new owner for each organization you own before deleting your account.",
        previewStale: true,
      };
    case "directory_managed_account":
      return {
        message:
          "Your organization's directory manages this account. Ask an administrator to remove you there first.",
        previewStale: true,
      };
    case "last_system_admin":
      return {
        message: "Make another account a platform operator before deleting this one.",
        previewStale: true,
      };
  }
  if (error instanceof ConnectError && error.code === Code.ResourceExhausted) {
    return {
      message: "Too many attempts. Wait a few minutes and try again.",
      previewStale: false,
    };
  }
  if (deletionUnsupported(error)) {
    return { message: DELETION_UNSUPPORTED_MESSAGE, previewStale: false };
  }
  return { message: userFacingError(error, DELETE_FAILED_MESSAGE), previewStale: false };
}

/** What the picker says under its rows, or null when the rows speak for themselves. */
export function ownerListNote(
  { candidates, partial }: OwnerCandidateList,
  { searching }: { searching: boolean },
): string | null {
  if (candidates.length > 0) {
    if (!partial) return null;
    return searching
      ? "More people match. Type more of the name to narrow the search."
      : "This list shows only some of the members. Search by name or email to find the others.";
  }
  if (partial) {
    return searching
      ? "None of the first matches can take over now. Type more of the name to narrow the search."
      : "None of the members loaded so far can take over now. Search by name or email to find the others.";
  }
  return searching ? "Nobody who matches can take over now." : "No other member can take over now.";
}

const TRANSFER_FAILED_MESSAGE = "Could not transfer ownership. Try again.";

export function describeTransferRefusal(error: unknown): string {
  if (error instanceof ConnectError) {
    if (error.code === Code.NotFound) {
      return "That person is no longer a member. Choose someone else.";
    }
    if (error.code === Code.PermissionDenied) {
      return "Ownership could not be transferred. That account may be deactivated, or you may no longer own this organization.";
    }
  }
  return userFacingError(error, TRANSFER_FAILED_MESSAGE);
}
