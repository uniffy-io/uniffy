import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";

const CODE_REFUSALS: Record<string, string> = {
  reauth_failed: "That code is not right. Try again.",
  second_factor_required: "Enter the code from your authenticator app.",
};

/** A refusal about the verification code only, which leaves the restore open for another try. */
export function restoreCodeRefusal(error: unknown): string | null {
  const reason = decodeErrorReason(error);
  return reason ? (CODE_REFUSALS[reason] ?? null) : null;
}

/** Why a restore did not go through, worded for the sign-in form the visitor returns to. */
export function restoreRefusalMessage(error: unknown): string {
  if (error instanceof ConnectError) {
    // The restore token lives five minutes; a fresh sign-in hands out a new one.
    if (error.code === Code.Unauthenticated) {
      return "That took too long. Sign in again to restore your account.";
    }
    if (error.code === Code.NotFound) {
      return "This account is no longer scheduled for deletion. Sign in again.";
    }
    // The grace period ended between the sign-in and the restore, or only an operator may undo it.
    if (error.code === Code.FailedPrecondition) {
      return "This account can no longer be restored by signing in. Write to the people who run this Uniffy server.";
    }
  }
  const raw = error instanceof Error ? error.message : "";
  return friendlyErrorMessage(raw) || "Could not restore the account. Try again.";
}
