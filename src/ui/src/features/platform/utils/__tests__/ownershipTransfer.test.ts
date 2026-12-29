import { describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { PlatformUserMembershipSchema } from "@uniffy/proto/superadmin/v1/system_directory_pb";
import {
  isActiveMember,
  needsNewOwnerFirst,
  organizationsHoldingUp,
  transferRefusalMessage,
  transferRequest,
} from "@/features/platform/utils/ownershipTransfer";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

function membership(name: string, fields: MessageInitShape<typeof PlatformUserMembershipSchema>) {
  return create(PlatformUserMembershipSchema, {
    organizationId: `org-${name.toLowerCase()}`,
    organizationName: name,
    isActive: true,
    role: "OWNER",
    ...fields,
  });
}

function ownershipRefusal(message: string): ConnectError {
  const error = new ConnectError(message, Code.FailedPrecondition);
  const value = new BinaryWriter()
    .tag(1, WireType.LengthDelimited)
    .string("organization_ownership_blocks_deletion")
    .tag(2, WireType.LengthDelimited)
    .string("uniffy")
    .finish();
  error.details.push({ type: "google.rpc.ErrorInfo", value });
  return error;
}

describe("transferRequest", () => {
  const transfer = { organizationId: "org-acme", newOwnerUserId: "user-2", reason: "Left" };

  it("always carries the operator's password, and a code only when one is required", () => {
    const typed = { password: "pw", code: " 123456 ", method: "totp" as const };

    expect(transferRequest(transfer, { ...typed, secondFactorRequired: false })).toEqual({
      ...transfer,
      password: "pw",
    });
    expect(transferRequest(transfer, { ...typed, secondFactorRequired: true })).toEqual({
      ...transfer,
      password: "pw",
      secondFactorCode: "123456",
      secondFactorMethod: "totp",
    });
  });
});

describe("transferRefusalMessage", () => {
  it("says why the person cannot become the owner", () => {
    expect(transferRefusalMessage(new ConnectError("Member not found", Code.NotFound))).toBe(
      "This person is not an active member of the organization. Pick somebody else.",
    );
    expect(
      transferRefusalMessage(
        new ConnectError("Ownership can only go to an active account", Code.PermissionDenied),
      ),
    ).toBe("Ownership can only go to an active account");
    expect(
      transferRefusalMessage(
        new ConnectError(
          "Validation error on 'new_owner_user_id': Already the owner",
          Code.InvalidArgument,
        ),
      ),
    ).toBe("Already the owner");
  });
});

describe("isActiveMember", () => {
  it("accepts an active membership of that organization only", () => {
    const memberships = [
      membership("Acme", { role: "MEMBER" }),
      membership("Globex", { role: "MEMBER", isActive: false }),
    ];

    expect(isActiveMember({ memberships }, "org-acme")).toBe(true);
    expect(isActiveMember({ memberships }, "org-globex")).toBe(false);
    expect(isActiveMember({ memberships }, "org-initech")).toBe(false);
  });
});

describe("organizations that hold a deletion up", () => {
  const memberships = [
    membership("Acme", {}),
    membership("Globex", {}),
    membership("Initech", { role: "ADMIN" }),
    membership("Hooli", { deletedAt: timestampFromDate(new Date("2026-12-01T00:00:00Z")) }),
  ];

  it("recognizes the refusal by its reason", () => {
    expect(needsNewOwnerFirst(ownershipRefusal("Choose a new owner"))).toBe(true);
    expect(needsNewOwnerFirst(new ConnectError("blocked", Code.FailedPrecondition))).toBe(false);
  });

  it("offers the owned organizations the refusal names", () => {
    const refusal = ownershipRefusal("Choose a new owner before deleting the account: Globex");
    expect(organizationsHoldingUp(refusal, memberships)).toEqual([
      { id: "org-globex", name: "Globex" },
    ]);
  });

  it("offers every live organization the person owns when none is named", () => {
    expect(
      organizationsHoldingUp(ownershipRefusal("Choose a new owner"), memberships).map(
        (organization) => organization.name,
      ),
    ).toEqual(["Acme", "Globex"]);
  });
});
