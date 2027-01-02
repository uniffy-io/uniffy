import { describe, expect, it } from "vitest";
import { Code, ConnectError } from "@connectrpc/connect";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { decodeErrorReason } from "@core/api/errorInfo";
import {
  isMemberLimitReached,
  isSignInRequired,
  MEMBER_LIMIT_MESSAGE,
  resolveAcceptState,
} from "@features/auth/acceptInviteState";

function errorInfo(reason: string, domain: string): Uint8Array {
  return new BinaryWriter()
    .tag(1, WireType.LengthDelimited)
    .string(reason)
    .tag(2, WireType.LengthDelimited)
    .string(domain)
    .finish();
}

function refusal(code: Code, detail?: Uint8Array): ConnectError {
  const error = new ConnectError("Sign in to accept this invitation", code);
  if (detail) error.details.push({ type: "google.rpc.ErrorInfo", value: detail });
  return error;
}

describe("resolveAcceptState", () => {
  const invitation = {
    email: "ada@example.com",
    accountExists: false,
    signInRequired: false,
    signedInEmail: null,
  };

  it("offers the account form when the email has no account", () => {
    expect(resolveAcceptState(invitation)).toBe("form");
  });

  it("asks to sign in when the email already has an account", () => {
    expect(resolveAcceptState({ ...invitation, accountExists: true })).toBe("sign-in");
  });

  it("asks to sign in once the anonymous accept was refused for an existing account", () => {
    expect(resolveAcceptState({ ...invitation, signInRequired: true })).toBe("sign-in");
  });

  it("shows the person their own invitations", () => {
    const own = { ...invitation, accountExists: true, signedInEmail: "Ada@Example.com" };
    expect(resolveAcceptState(own)).toBe("invitations");
  });

  it("never offers the form to somebody who is signed in", () => {
    for (const accountExists of [true, false]) {
      const other = { ...invitation, accountExists, signedInEmail: "bob@example.com" };
      expect(resolveAcceptState(other)).toBe("sign-out");
    }
  });
});

describe("decodeErrorReason", () => {
  it("reads the reason of a uniffy ErrorInfo detail whatever the code", () => {
    expect(
      decodeErrorReason(refusal(Code.FailedPrecondition, errorInfo("sign_in_required", "uniffy"))),
    ).toBe("sign_in_required");
    expect(
      decodeErrorReason(refusal(Code.PermissionDenied, errorInfo("membership_required", "uniffy"))),
    ).toBe("membership_required");
  });

  it("returns null without a readable uniffy reason", () => {
    expect(decodeErrorReason(refusal(Code.FailedPrecondition))).toBeNull();
    expect(
      decodeErrorReason(refusal(Code.FailedPrecondition, errorInfo("sign_in_required", "other"))),
    ).toBeNull();
    expect(decodeErrorReason(refusal(Code.FailedPrecondition, errorInfo("", "uniffy")))).toBeNull();
    expect(
      decodeErrorReason(refusal(Code.FailedPrecondition, new Uint8Array([0x0a, 0x7f]))),
    ).toBeNull();
    expect(decodeErrorReason(new Error("sign_in_required"))).toBeNull();
  });
});

describe("isSignInRequired", () => {
  it("recognises the sign-in reason only on a failed precondition", () => {
    expect(
      isSignInRequired(refusal(Code.FailedPrecondition, errorInfo("sign_in_required", "uniffy"))),
    ).toBe(true);
    expect(
      isSignInRequired(refusal(Code.PermissionDenied, errorInfo("sign_in_required", "uniffy"))),
    ).toBe(false);
    expect(
      isSignInRequired(refusal(Code.FailedPrecondition, errorInfo("invitation_expired", "uniffy"))),
    ).toBe(false);
    expect(
      isSignInRequired(refusal(Code.FailedPrecondition, errorInfo("sign_in_required", "other"))),
    ).toBe(false);
    expect(isSignInRequired(refusal(Code.FailedPrecondition))).toBe(false);
  });
});

describe("isMemberLimitReached", () => {
  it("recognises the member cap refusal whatever the code", () => {
    expect(
      isMemberLimitReached(
        refusal(Code.InvalidArgument, errorInfo("member_limit_reached", "uniffy")),
      ),
    ).toBe(true);
  });

  it("ignores other refusals and plain errors", () => {
    expect(
      isMemberLimitReached(
        refusal(Code.FailedPrecondition, errorInfo("sign_in_required", "uniffy")),
      ),
    ).toBe(false);
    expect(isMemberLimitReached(refusal(Code.InvalidArgument))).toBe(false);
    expect(isMemberLimitReached(new Error("member_limit_reached"))).toBe(false);
  });

  it("points at the owner and names no seats, which a self-hosted deployment does not sell", () => {
    expect(MEMBER_LIMIT_MESSAGE).toContain("Contact your organization owner");
    expect(MEMBER_LIMIT_MESSAGE).not.toMatch(/seat/i);
  });
});
