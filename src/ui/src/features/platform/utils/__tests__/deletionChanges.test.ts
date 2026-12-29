import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { PlatformUserSummarySchema } from "@uniffy/proto/superadmin/v1/system_directory_pb";
import {
  deletionChangePrompt,
  deletionChangeRefusal,
} from "@/features/platform/utils/deletionChanges";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

const NOW = new Date("2026-12-14T12:00:00Z");

function scheduled(date: string, fields: MessageInitShape<typeof PlatformUserSummarySchema> = {}) {
  return create(PlatformUserSummarySchema, {
    id: "user-1",
    email: "eve@uniffy.io",
    deletionScheduledFor: timestampFromDate(new Date(date)),
    ...fields,
  });
}

function refusal(code: Code, message: string, reason?: string): ConnectError {
  const error = new ConnectError(message, code);
  if (reason) {
    const value = new BinaryWriter()
      .tag(1, WireType.LengthDelimited)
      .string(reason)
      .tag(2, WireType.LengthDelimited)
      .string("uniffy")
      .finish();
    error.details.push({ type: "google.rpc.ErrorInfo", value });
  }
  return error;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  setPreferredTimeZone("UTC");
});

afterEach(() => {
  vi.useRealTimers();
  setPreferredTimeZone(null);
});

describe("deletionChangePrompt", () => {
  it("warns that a release after the date starts the erasure", () => {
    expect(deletionChangePrompt("release", scheduled("2026-12-12T12:00:00Z")).description).toBe(
      "The date has passed, so the erasure starts right away. Nothing brings the account back after that.",
    );
  });

  it("names the date a release before it leaves standing", () => {
    expect(deletionChangePrompt("release", scheduled("2026-12-17T09:30:00Z")).description).toBe(
      "The erasure goes ahead on Dec 17, 2026, 9:30 AM UTC, as it was scheduled.",
    );
  });

  it("mentions the owner's way back only while there is one", () => {
    expect(deletionChangePrompt("hold", scheduled("2026-12-17T12:00:00Z")).description).toContain(
      "by signing in",
    );
    expect(
      deletionChangePrompt("hold", scheduled("2026-12-12T12:00:00Z")).description,
    ).not.toContain("by signing in");
  });

  it("says that cancelling also ends a hold", () => {
    const held = scheduled("2026-12-17T12:00:00Z", {
      deletion: { heldAt: timestampFromDate(NOW) },
    });
    expect(deletionChangePrompt("cancel", held).description).toContain("ends the hold");
  });
});

describe("deletionChangeRefusal", () => {
  it("knows when the account moved on and what shows it needs a reload", () => {
    expect(
      deletionChangeRefusal(refusal(Code.FailedPrecondition, "started", "account_erasure_started")),
    ).toEqual({
      message: "The erasure has already started, so it can no longer be put on hold.",
      outdated: true,
    });
    expect(
      deletionChangeRefusal(
        refusal(Code.FailedPrecondition, "no", "account_deletion_not_cancellable"),
      ),
    ).toEqual({
      message: "The erasure has already started, so it can no longer be cancelled.",
      outdated: true,
    });
    expect(deletionChangeRefusal(refusal(Code.NotFound, "Account deletion not found"))).toEqual({
      message: "This account is no longer scheduled for deletion.",
      outdated: true,
    });
  });

  it("leaves any other refusal to the shared copy", () => {
    expect(deletionChangeRefusal(refusal(Code.ResourceExhausted, "slow down"))).toEqual({
      message: "Too many requests. Please wait a moment and try again.",
      outdated: false,
    });
  });
});
