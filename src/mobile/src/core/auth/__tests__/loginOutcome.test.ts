import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { LoginResponseSchema } from "@uniffy/proto/auth/v1/auth_pb";
import { describe, expect, it } from "vitest";
import { toLoginOutcome } from "@core/auth/loginOutcome";

describe("toLoginOutcome", () => {
  it("hands session tokens through untouched", () => {
    const response = create(LoginResponseSchema, {
      result: { case: "authResult", value: { accessToken: "access", refreshToken: "refresh" } },
    });
    const outcome = toLoginOutcome(response);
    expect(outcome.status).toBe("session");
    expect(outcome.status === "session" && outcome.tokens.accessToken).toBe("access");
  });

  it("maps a second-factor challenge and a forced enrollment", () => {
    expect(
      toLoginOutcome(
        create(LoginResponseSchema, {
          result: {
            case: "mfaChallenge",
            value: { challengeToken: "challenge", methods: ["totp", "recovery_code"] },
          },
        }),
      ),
    ).toEqual({ status: "mfa", challengeToken: "challenge", methods: ["totp", "recovery_code"] });
    expect(
      toLoginOutcome(
        create(LoginResponseSchema, {
          result: { case: "enrollmentRequired", value: { enrollmentToken: "enroll" } },
        }),
      ),
    ).toEqual({ status: "enroll", enrollmentToken: "enroll" });
  });

  it("maps an account awaiting erasure to its restore token and date, with no session", () => {
    const scheduledFor = new Date("2027-01-13T09:30:00Z");
    const outcome = toLoginOutcome(
      create(LoginResponseSchema, {
        result: {
          case: "pendingDeletion",
          value: { restoreToken: "restore", scheduledFor: timestampFromDate(scheduledFor) },
        },
      }),
    );
    expect(outcome).toEqual({
      status: "pending_deletion",
      restoreToken: "restore",
      scheduledFor,
      secondFactorRequired: false,
      paidPlanEnded: false,
    });
  });

  it("says when restoring the account needs a verification code", () => {
    const outcome = toLoginOutcome(
      create(LoginResponseSchema, {
        result: {
          case: "pendingDeletion",
          value: { restoreToken: "restore", secondFactorRequired: true },
        },
      }),
    );
    expect(outcome).toMatchObject({ status: "pending_deletion", secondFactorRequired: true });
  });

  it("says when a paid plan ended with the request", () => {
    const outcome = toLoginOutcome(
      create(LoginResponseSchema, {
        result: {
          case: "pendingDeletion",
          value: { restoreToken: "restore", paidPlanEnded: true },
        },
      }),
    );
    expect(outcome).toMatchObject({ status: "pending_deletion", paidPlanEnded: true });
  });

  it("keeps a pending deletion without a date usable", () => {
    const outcome = toLoginOutcome(
      create(LoginResponseSchema, {
        result: { case: "pendingDeletion", value: { restoreToken: "restore" } },
      }),
    );
    expect(outcome).toEqual({
      status: "pending_deletion",
      restoreToken: "restore",
      scheduledFor: null,
      secondFactorRequired: false,
      paidPlanEnded: false,
    });
  });

  it("refuses a response that carries no outcome", () => {
    expect(() => toLoginOutcome(create(LoginResponseSchema))).toThrow("Unexpected login response");
  });
});
