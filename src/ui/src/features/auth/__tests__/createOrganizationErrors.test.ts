import { describe, expect, it, vi } from "vitest";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { FREE_ORG_LIMIT_REASON, friendlyErrorMessage } from "@/config/errorMessages";
import { BILLING_ERROR_REASONS, billingRejection } from "@/features/billing/utils/billingErrors";
import {
  CREATION_NOT_ALLOWED_MESSAGE,
  createOrganizationErrors,
} from "@/features/auth/utils/createOrganizationErrors";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

const LIMIT_COPY =
  "You have reached the limit of Free organizations you can create. Upgrade one of them to create another.";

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

const freeOrgLimit = () =>
  refusal(
    Code.FailedPrecondition,
    "You have reached the limit of Free organizations you can create",
    "billing_free_org_limit",
  );

describe("createOrganizationErrors", () => {
  it("shows the Free organization limit on the form with the way out", () => {
    expect(createOrganizationErrors(freeOrgLimit())).toEqual({ form: LIMIT_COPY });
  });

  it("reads the limit from the typed reason, not the message", () => {
    const untyped = refusal(
      Code.FailedPrecondition,
      "You have reached the limit of Free organizations you can create",
    );
    expect(createOrganizationErrors(untyped)).toBeNull();
    const foreign = refusal(Code.FailedPrecondition, "Billing is off", "billing_disabled");
    expect(createOrganizationErrors(foreign)).toBeNull();
  });

  it("keeps field, policy and rate refusals where they were", () => {
    expect(
      createOrganizationErrors(
        refusal(Code.InvalidArgument, "Validation error on 'slug': slug is already in use"),
      ),
    ).toEqual({ slug: "Slug is already in use" });
    expect(createOrganizationErrors(refusal(Code.PermissionDenied, "not allowed"))).toEqual({
      form: CREATION_NOT_ALLOWED_MESSAGE,
    });
    expect(createOrganizationErrors(refusal(Code.ResourceExhausted, "slow down"))).toEqual({
      form: "Too many requests. Please wait a moment and try again.",
    });
  });
});

describe("Free organization limit copy", () => {
  it("words the bare reason the same way everywhere it surfaces", () => {
    expect(friendlyErrorMessage(FREE_ORG_LIMIT_REASON)).toBe(LIMIT_COPY);
    expect(BILLING_ERROR_REASONS.has(FREE_ORG_LIMIT_REASON)).toBe(true);
    expect(billingRejection(freeOrgLimit(), "Failed to create")).toBe(FREE_ORG_LIMIT_REASON);
  });
});
