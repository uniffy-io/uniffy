import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@core/api/errorInfo";
import { formatDateLong } from "@shared/lib/dateFormatting";
import { userFacingError } from "@shared/lib/userFacingError";

/** A sign-in the server answered with a restore token instead of a session. */
export type PendingDeletion = {
  restoreToken: string;
  scheduledFor: Date | null;
  secondFactorRequired: boolean;
};

export type RestoreFailure = {
  message: string;
  /** The restore token is spent or useless, so the person starts over from the sign-in form. */
  backToSignIn: boolean;
};

const NOT_CANCELLABLE_REASON = "account_deletion_not_cancellable";
// Refusals about the verification code only; the restore stays open for another try.
const CODE_REFUSALS: Record<string, string> = {
  reauth_failed: "That code is not right. Try again.",
  second_factor_required: "Enter the code from your authenticator app.",
};

export function pendingDeletionMessage(scheduledFor: Date | null): string {
  return scheduledFor
    ? `This account is scheduled for deletion on ${formatDateLong(scheduledFor)}.`
    : "This account is scheduled for deletion.";
}

export function describeRestoreFailure(error: unknown): RestoreFailure {
  const reason = decodeErrorReason(error);
  if (reason && CODE_REFUSALS[reason]) {
    return { message: CODE_REFUSALS[reason], backToSignIn: false };
  }
  if (reason === NOT_CANCELLABLE_REASON) {
    return {
      message:
        "This account can no longer be restored by signing in. Write to the people who run this Uniffy server.",
      backToSignIn: true,
    };
  }
  if (error instanceof ConnectError) {
    // The restore token lives for a few minutes; a fresh sign-in issues another.
    if (error.code === Code.Unauthenticated) {
      return {
        message: "That took too long. Sign in again to restore your account.",
        backToSignIn: true,
      };
    }
    if (error.code === Code.NotFound) {
      return {
        message: "This account is no longer scheduled for deletion. Sign in again.",
        backToSignIn: true,
      };
    }
  }
  return {
    message: userFacingError(error, "Could not restore the account. Try again."),
    backToSignIn: false,
  };
}
