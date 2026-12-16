import { afterEach, describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { PlatformUserSummarySchema } from "@uniffy/proto/superadmin/v1/system_directory_pb";
import {
  deletionBadgeLabel,
  isOperatorConfirmationMissing,
  platformUserActions,
  scheduleDeletionRequest,
  userLifecycle,
  type OperatorConfirmation,
} from "@/features/platform/utils/userActions";

const NOW = new Date("2026-12-14T12:00:00Z");

function user(fields: MessageInitShape<typeof PlatformUserSummarySchema> = {}) {
  return create(PlatformUserSummarySchema, {
    id: "user-1",
    email: "eve@uniffy.io",
    isActive: true,
    ...fields,
  });
}

function scheduled(fields: MessageInitShape<typeof PlatformUserSummarySchema> = {}) {
  return user({
    isActive: false,
    deletionScheduledFor: timestampFromDate(new Date("2027-01-13T12:00:00Z")),
    ...fields,
  });
}

function erased() {
  return scheduled({ erasedAt: timestampFromDate(new Date("2027-01-13T12:05:00Z")) });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("userLifecycle", () => {
  it("tells an account awaiting erasure and an erased one from a deactivated one", () => {
    expect(userLifecycle(user())).toBe("active");
    expect(userLifecycle(user({ isActive: false }))).toBe("inactive");
    expect(userLifecycle(scheduled())).toBe("deletion-scheduled");
    expect(userLifecycle(erased())).toBe("erased");
  });
});

describe("platformUserActions", () => {
  it("offers deactivation and a scheduled deletion on an active account", () => {
    expect(platformUserActions(user(), false)).toMatchObject({
      forceLogout: true,
      toggleSystemAdmin: true,
      toggleActive: true,
      scheduleDeletion: true,
      cancelDeletion: false,
    });
  });

  it("offers a scheduled deletion on a deactivated account too", () => {
    expect(platformUserActions(user({ isActive: false }), false)).toMatchObject({
      toggleActive: true,
      scheduleDeletion: true,
      cancelDeletion: false,
    });
  });

  it("swaps reactivation for cancelling the deletion while one is scheduled", () => {
    expect(platformUserActions(scheduled(), false)).toMatchObject({
      forceLogout: false,
      toggleSystemAdmin: false,
      toggleActive: false,
      scheduleDeletion: false,
      cancelDeletion: true,
    });
  });

  it("still lets the operator role be taken from an account that awaits erasure", () => {
    expect(platformUserActions(scheduled({ isSystemAdmin: true }), false)).toMatchObject({
      toggleSystemAdmin: true,
      cancelDeletion: true,
    });
  });

  it("offers nothing on an erased account", () => {
    expect(Object.values(platformUserActions(erased(), false))).toEqual(
      Array.from({ length: 7 }, () => false),
    );
  });

  it("never offers the operator a scheduled deletion of their own account", () => {
    expect(platformUserActions(user({ isSystemAdmin: true }), true)).toMatchObject({
      forceLogout: false,
      toggleSystemAdmin: false,
      toggleActive: false,
      scheduleDeletion: false,
      cancelDeletion: false,
    });
  });

  it("keeps the two-factor resets where they were", () => {
    expect(
      platformUserActions(user({ mfaEnabled: true, isSystemAdmin: true }), false),
    ).toMatchObject({ requestPeerMfaReset: true, resetMfaDirect: false });
    expect(platformUserActions(user({ mfaEnabled: true }), false)).toMatchObject({
      requestPeerMfaReset: false,
      resetMfaDirect: true,
    });
    expect(
      platformUserActions(user({ mfaEnabled: true, orgMembershipsCount: 2 }), false),
    ).toMatchObject({ requestPeerMfaReset: false, resetMfaDirect: false });
    expect(platformUserActions(user({ mfaEnabled: true }), true)).toMatchObject({
      requestPeerMfaReset: false,
      resetMfaDirect: false,
    });
  });
});

describe("deletionBadgeLabel", () => {
  it("counts down to the erasure", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(
      deletionBadgeLabel(
        scheduled({ deletionScheduledFor: timestampFromDate(new Date("2026-12-17T12:00:00Z")) }),
      ),
    ).toBe("Deletion in 3d");
  });

  it("says soon once the date has passed or the waiting period was skipped", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    expect(deletionBadgeLabel(scheduled({ deletionScheduledFor: timestampFromDate(NOW) }))).toBe(
      "Deletion soon",
    );
    expect(deletionBadgeLabel(user())).toBe("Deletion soon");
  });
});

describe("operator confirmation for a deletion without a grace period", () => {
  const schedule = {
    userId: "user-1",
    reason: "Requested by mail",
    skipGrace: true,
    deleteAuthoredContent: false,
  };

  function confirmation(fields: Partial<OperatorConfirmation> = {}): OperatorConfirmation {
    return {
      password: "operator-password",
      code: "",
      method: "totp",
      secondFactorRequired: false,
      ...fields,
    };
  }

  it("sends neither password nor code when the grace period is kept", () => {
    const kept = { ...schedule, skipGrace: false };

    expect(
      scheduleDeletionRequest(kept, confirmation({ code: "123456", secondFactorRequired: true })),
    ).toEqual(kept);
  });

  it("sends the password alone for an operator without two factor authentication", () => {
    expect(scheduleDeletionRequest(schedule, confirmation({ code: "123456" }))).toEqual({
      ...schedule,
      password: "operator-password",
    });
  });

  it("sends the trimmed code and its method when two factor authentication is on", () => {
    expect(
      scheduleDeletionRequest(
        schedule,
        confirmation({
          code: " abcd-efgh ",
          method: "recovery_code",
          secondFactorRequired: true,
        }),
      ),
    ).toEqual({
      ...schedule,
      password: "operator-password",
      secondFactorCode: "abcd-efgh",
      secondFactorMethod: "recovery_code",
    });
  });

  it("asks for nothing while the grace period is kept", () => {
    expect(isOperatorConfirmationMissing(false, confirmation({ password: "" }))).toBe(false);
  });

  it("holds the request back until the password is typed", () => {
    expect(isOperatorConfirmationMissing(true, confirmation({ password: "" }))).toBe(true);
    expect(isOperatorConfirmationMissing(true, confirmation())).toBe(false);
  });

  it("holds the request back until the code is typed when one is required", () => {
    const required = confirmation({ secondFactorRequired: true });

    expect(isOperatorConfirmationMissing(true, { ...required, code: "  " })).toBe(true);
    expect(isOperatorConfirmationMissing(true, { ...required, code: "123456" })).toBe(false);
  });
});
