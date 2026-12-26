import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { describeRestoreFailure, pendingDeletionMessage } from "@features/auth/accountRestore";
import { formatDeadline } from "@shared/lib/zonedTime";

function withReason(error: ConnectError, reason: string): ConnectError {
  const value = new BinaryWriter()
    .tag(1, WireType.LengthDelimited)
    .string(reason)
    .tag(2, WireType.LengthDelimited)
    .string("uniffy")
    .finish();
  error.details.push({ type: "google.rpc.ErrorInfo", value });
  return error;
}

describe("pendingDeletionMessage", () => {
  it("names the moment of the erasure", () => {
    const scheduledFor = new Date(2027, 0, 13, 12);
    expect(pendingDeletionMessage(scheduledFor)).toBe(
      `This account is scheduled for deletion on ${formatDeadline(scheduledFor)}.`,
    );
  });

  it("still reads as a sentence without a date", () => {
    expect(pendingDeletionMessage(null)).toBe("This account is scheduled for deletion.");
  });
});

describe("describeRestoreFailure", () => {
  it("asks to sign in again once the restore token expired", () => {
    const failure = describeRestoreFailure(
      new ConnectError("Sign in again to restore the account", Code.Unauthenticated),
    );
    expect(failure).toEqual({
      message: "That took too long. Sign in again to restore your account.",
      backToSignIn: true,
    });
  });

  it("keeps the restore open when only the verification code was refused", () => {
    const wrong = describeRestoreFailure(
      withReason(new ConnectError("Not confirmed", Code.PermissionDenied), "reauth_failed"),
    );
    expect(wrong).toEqual({ message: "That code is not right. Try again.", backToSignIn: false });

    const missing = describeRestoreFailure(
      withReason(
        new ConnectError("A verification code is required", Code.FailedPrecondition),
        "second_factor_required",
      ),
    );
    expect(missing).toEqual({
      message: "Enter the code from your authenticator app.",
      backToSignIn: false,
    });
  });

  it("returns to the form when the deletion can no longer be cancelled", () => {
    const failure = describeRestoreFailure(
      withReason(
        new ConnectError(
          "Only a platform operator can restore this account",
          Code.FailedPrecondition,
        ),
        "account_deletion_not_cancellable",
      ),
    );
    expect(failure.backToSignIn).toBe(true);
    expect(failure.message).toBe(
      "This account can no longer be restored by signing in. Write to the people who run this Uniffy server.",
    );
  });

  it("returns to the form when no deletion is open any more", () => {
    const failure = describeRestoreFailure(
      new ConnectError("Account deletion not found", Code.NotFound),
    );
    expect(failure.backToSignIn).toBe(true);
  });

  it("keeps the restore prompt for a failure that a retry can fix, without leaking its text", () => {
    const fallback = { message: "Could not restore the account. Try again.", backToSignIn: false };
    expect(describeRestoreFailure(new ConnectError("upstream reset", Code.Unavailable))).toEqual(
      fallback,
    );
    expect(describeRestoreFailure(new Error("socket hang up"))).toEqual(fallback);
    expect(describeRestoreFailure(new ConnectError("Bad state", Code.FailedPrecondition))).toEqual(
      fallback,
    );
  });
});
