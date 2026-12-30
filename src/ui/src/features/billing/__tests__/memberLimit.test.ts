import { describe, expect, it, vi } from "vitest";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { friendlyErrorMessage } from "@/config/errorMessages";
import type { BillingUsageInfo } from "@/features/billing/types/billing";
import {
  isMemberLimitReached,
  MEMBER_LIMIT_DETAIL,
  memberLimitGuidance,
  memberLimitMessage,
  seatUsage,
} from "@/features/billing/utils/memberLimit";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

function refusal(reason: string | null): ConnectError {
  const error = new ConnectError("Organization has reached its member cap", Code.InvalidArgument);
  if (reason !== null) {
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

const usage = (overrides: Partial<BillingUsageInfo> = {}): BillingUsageInfo => ({
  activeMembers: 8,
  pendingInvitations: 1,
  maxMembers: 10,
  storageUsedBytes: 0,
  storageQuotaBytes: null,
  ...overrides,
});

describe("isMemberLimitReached", () => {
  it("reads the typed reason, not the message", () => {
    expect(isMemberLimitReached(refusal("member_limit_reached"))).toBe(true);
    expect(isMemberLimitReached(refusal("billing_disabled"))).toBe(false);
    expect(isMemberLimitReached(refusal(null))).toBe(false);
    expect(isMemberLimitReached(new Error("member_limit_reached"))).toBe(false);
  });
});

describe("memberLimitGuidance", () => {
  it("offers seats only to the owner of an organization with billing", () => {
    expect(memberLimitGuidance(true, true)).toBe("add_seats");
    expect(memberLimitGuidance(true, false)).toBe("ask_owner");
  });

  it("names no seats when the deployment does not sell plans", () => {
    expect(memberLimitGuidance(false, true)).toBe("generic");
    expect(memberLimitGuidance(null, false)).toBe("generic");
    expect(memberLimitMessage("generic")).toBe("The organization is full.");
    expect(MEMBER_LIMIT_DETAIL.generic).toBeNull();
  });

  it("says the same sentence as the toast any other refusal at the cap raises", () => {
    expect(friendlyErrorMessage("member_limit_reached")).toBe(memberLimitMessage("generic"));
  });

  it("tells everyone else to ask the owner", () => {
    expect(memberLimitMessage("ask_owner")).toBe(
      "The organization is full. Ask your organization owner to add seats.",
    );
  });
});

describe("seatUsage", () => {
  it("counts pending invitations against the cap", () => {
    expect(seatUsage(usage())).toEqual({ used: 9, cap: 10, pending: 1, full: false });
    expect(seatUsage(usage({ pendingInvitations: 2 }))?.full).toBe(true);
  });

  it("is null without a cap to measure", () => {
    expect(seatUsage(usage({ maxMembers: null }))).toBeNull();
  });
});
