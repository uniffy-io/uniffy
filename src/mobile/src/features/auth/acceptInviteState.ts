import { Code, ConnectError } from "@connectrpc/connect";
import { decodeErrorReason } from "@core/api/errorInfo";

/**
 * What the accept screen offers: the form for a new account, the way to sign in, the invitations of
 * the account that is signed in, or signing out of an account the invitation is not for.
 */
export type AcceptInviteState = "form" | "sign-in" | "invitations" | "sign-out";

export interface AcceptInviteInput {
  /** Address the invitation was sent to. */
  email: string;
  accountExists: boolean;
  /** The anonymous accept was refused because the email already has an account. */
  signInRequired: boolean;
  /** Address of the open session, or null. */
  signedInEmail: string | null;
}

export function resolveAcceptState({
  email,
  accountExists,
  signInRequired,
  signedInEmail,
}: AcceptInviteInput): AcceptInviteState {
  if (signedInEmail !== null)
    return signedInEmail.toLowerCase() === email.toLowerCase() ? "invitations" : "sign-out";
  return accountExists || signInRequired ? "sign-in" : "form";
}

const SIGN_IN_REQUIRED_REASON = "sign_in_required";

/** The anonymous accept refused an email that already has an account. */
export function isSignInRequired(err: unknown): boolean {
  return (
    err instanceof ConnectError &&
    err.code === Code.FailedPrecondition &&
    decodeErrorReason(err) === SIGN_IN_REQUIRED_REASON
  );
}

const MEMBER_LIMIT_REACHED_REASON = "member_limit_reached";

/**
 * The organization has no room for another member. The app cannot tell whether the deployment
 * sells seats or an operator set the cap, so the copy names neither.
 */
export const MEMBER_LIMIT_MESSAGE = "The organization is full. Contact your organization owner.";

/** Accepting an invitation was refused because the organization is at its member cap. */
export function isMemberLimitReached(err: unknown): boolean {
  return decodeErrorReason(err) === MEMBER_LIMIT_REACHED_REASON;
}
