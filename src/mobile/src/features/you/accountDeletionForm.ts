import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@core/api/errorInfo";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
} from "@features/you/accountDeletionSerializer";
import { formatDateLong } from "@shared/lib/dateFormatting";
import { userFacingError } from "@shared/lib/userFacingError";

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
    deleteAuthoredContent: form.deleteAuthoredContent,
  };
}

/** Says when the account goes. Without a grace period there is nothing to restore. */
export function erasureSummary(preview: AccountDeletionPreview): string {
  if (preview.graceDays <= 0 || !preview.scheduledFor) {
    return "Your account will be erased within the hour. This cannot be undone.";
  }
  return `Your account will be erased on ${formatDateLong(preview.scheduledFor)}. Until then, you can sign in and restore it.`;
}

/** What the sign-in screen shows once the request went through and the session is gone. */
export function deletionScheduledNotice(scheduledFor: Date | null, graceDays: number): string {
  if (graceDays <= 0 || !scheduledFor) {
    return "Your account is being deleted. This cannot be undone.";
  }
  return `Your account is scheduled for deletion on ${formatDateLong(scheduledFor)}. Sign in before then to restore it.`;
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

export function describeDeletionRefusal(
  error: unknown,
  { secondFactorRequired }: { secondFactorRequired: boolean },
): DeletionRefusal {
  switch (decodeErrorReason(error)) {
    case "reauth_failed":
      return {
        message: secondFactorRequired
          ? "The password or verification code is incorrect."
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
  return { message: userFacingError(error, DELETE_FAILED_MESSAGE), previewStale: false };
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
