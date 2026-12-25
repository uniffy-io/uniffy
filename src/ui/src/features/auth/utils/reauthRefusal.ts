import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@/config/api";

export interface ReauthRefusal {
  kind:
    | "credentials"
    | "second-factor-required"
    | "throttled"
    /** The session itself ended; the transport is already taking the tab to sign-in. */
    | "signed-out";
  message: string | null;
}

/** Why a call that asks for the password again was refused, or null when that was not the reason. */
export function reauthRefusal(
  error: unknown,
  account: { secondFactorRequired: boolean },
): ReauthRefusal | null {
  if (!(error instanceof ConnectError)) return null;
  const reason = decodeErrorReason(error);
  if (error.code === Code.PermissionDenied && reason === "reauth_failed") {
    return {
      kind: "credentials",
      message: account.secondFactorRequired
        ? "The password or verification code is incorrect. Each code works only once."
        : "That password is incorrect.",
    };
  }
  if (reason === "second_factor_required") {
    return { kind: "second-factor-required", message: "Enter a verification code to continue." };
  }
  if (error.code === Code.ResourceExhausted) {
    return {
      kind: "throttled",
      message: "Too many attempts. Wait a few minutes and try again.",
    };
  }
  if (error.code === Code.Unauthenticated) return { kind: "signed-out", message: null };
  return null;
}
