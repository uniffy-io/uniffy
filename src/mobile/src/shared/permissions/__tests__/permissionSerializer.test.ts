import { create } from "@bufbuild/protobuf";
import { AccessMode, ContentRole } from "@uniffy/proto/common/v1/common_pb";
import { ContentAccessPolicySchema } from "@uniffy/proto/permissions/v1/permissions_pb";
import { describe, expect, it } from "vitest";
import { accessModeToProto, policyToPlain } from "@shared/permissions/permissionSerializer";

const policy = (init: Parameters<typeof create<typeof ContentAccessPolicySchema>>[1]) =>
  policyToPlain(create(ContentAccessPolicySchema, init));

describe("policyToPlain", () => {
  it("keeps the mode an item has of its own", () => {
    expect(
      policy({
        accessMode: AccessMode.EXPLICIT_MEMBERS,
        effectiveAccessMode: AccessMode.EXPLICIT_MEMBERS,
      }),
    ).toMatchObject({ accessMode: "EXPLICIT_MEMBERS", effectiveAccessMode: "EXPLICIT_MEMBERS" });
  });

  it("does not take an item that follows the organization for a private one", () => {
    expect(
      policy({
        accessMode: AccessMode.UNSPECIFIED,
        effectiveAccessMode: AccessMode.OPEN_TO_ORG,
      }),
    ).toMatchObject({ accessMode: null, effectiveAccessMode: "OPEN_TO_ORG" });
  });

  it("leaves an inherited role open", () => {
    expect(policy({ accessMode: AccessMode.OPEN_TO_ORG }).baselineRole).toBeNull();
    expect(
      policy({ accessMode: AccessMode.OPEN_TO_ORG, baselineRole: ContentRole.EDITOR }).baselineRole,
    ).toBe("EDITOR");
  });
});

describe("accessModeToProto", () => {
  it("hands an item back to the default", () => {
    expect(accessModeToProto(null)).toBe(AccessMode.UNSPECIFIED);
    expect(accessModeToProto("OWNER_ONLY")).toBe(AccessMode.OWNER_ONLY);
  });
});
