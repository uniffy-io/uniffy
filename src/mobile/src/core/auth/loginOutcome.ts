import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { AuthResult, LoginResponse } from "@uniffy/proto/auth/v1/auth_pb";

export type LoginOutcome =
  | { status: "session"; tokens: AuthResult }
  | { status: "mfa"; challengeToken: string; methods: string[] }
  | { status: "enroll"; enrollmentToken: string }
  /** The password was right, but the account is locked awaiting erasure and holds no session. */
  | {
      status: "pending_deletion";
      restoreToken: string;
      scheduledFor: Date | null;
      /** The account has two factor authentication on, so restoring it asks for a code. */
      secondFactorRequired: boolean;
      /** A paid plan ended with the request, and restoring the account does not bring it back. */
      paidPlanEnded: boolean;
    };

export function toLoginOutcome(response: LoginResponse): LoginOutcome {
  const { result } = response;
  switch (result.case) {
    case "authResult":
      return { status: "session", tokens: result.value };
    case "mfaChallenge":
      return {
        status: "mfa",
        challengeToken: result.value.challengeToken,
        methods: result.value.methods,
      };
    case "enrollmentRequired":
      return { status: "enroll", enrollmentToken: result.value.enrollmentToken };
    case "pendingDeletion":
      return {
        status: "pending_deletion",
        restoreToken: result.value.restoreToken,
        scheduledFor: result.value.scheduledFor ? timestampDate(result.value.scheduledFor) : null,
        secondFactorRequired: result.value.secondFactorRequired,
        paidPlanEnded: result.value.paidPlanEnded,
      };
    default:
      throw new Error("Unexpected login response");
  }
}
