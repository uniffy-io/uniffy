import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import {
  EMPTY_DELETION_FORM,
  canSubmitDeletion,
  deletionBlockers,
  deletionScheduledNotice,
  noticeShownUntil,
  describeDeletionRefusal,
  describeTransferRefusal,
  emailDiverges,
  emailMatches,
  erasureSummary,
  secondFactorCodeComplete,
  toDeleteAccountRequest,
  type DeletionForm,
} from "@features/you/accountDeletionForm";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
} from "@features/you/accountDeletionSerializer";
import { formatDateLong } from "@shared/lib/dateFormatting";

const EMAIL = "ada@example.com";
const SCHEDULED_FOR = new Date(2027, 0, 13, 12);

const TEAM: DeletionOrganization = {
  id: "org-t",
  name: "Team",
  slug: "team",
  roleLabel: "Owner",
  otherActiveMemberCount: 2,
};

function preview(overrides: Partial<AccountDeletionPreview> = {}): AccountDeletionPreview {
  return {
    leaving: [],
    erased: [],
    transferRequired: [],
    directoryManaged: [],
    unrecognized: [],
    graceDays: 30,
    scheduledFor: SCHEDULED_FOR,
    secondFactorRequired: false,
    passwordSet: true,
    lastSystemAdmin: false,
    ...overrides,
  };
}

function form(overrides: Partial<DeletionForm> = {}): DeletionForm {
  return { ...EMPTY_DELETION_FORM, password: "hunter2", confirmEmail: EMAIL, ...overrides };
}

function refusal(code: Code, reason?: string): ConnectError {
  const error = new ConnectError("internal detail", code);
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

describe("deletionBlockers", () => {
  it("is empty for an account that can be deleted", () => {
    expect(deletionBlockers(preview())).toEqual([]);
  });

  it("lists every organization that needs a new owner, then the account blockers", () => {
    const other = { ...TEAM, id: "org-o", name: "Other" };
    expect(
      deletionBlockers(
        preview({ transferRequired: [TEAM, other], lastSystemAdmin: true, passwordSet: false }),
      ),
    ).toEqual([
      { kind: "transfer_required", organization: TEAM },
      { kind: "transfer_required", organization: other },
      { kind: "last_system_admin" },
      { kind: "password_required" },
    ]);
  });

  it("puts directory managed organizations first and blocks on outcomes it does not know", () => {
    const corp = { ...TEAM, id: "org-c", name: "Corp" };
    const newer = { ...TEAM, id: "org-n", name: "Newer" };
    expect(
      deletionBlockers(
        preview({ transferRequired: [TEAM], directoryManaged: [corp], unrecognized: [newer] }),
      ),
    ).toEqual([
      { kind: "directory_managed", organization: corp },
      { kind: "transfer_required", organization: TEAM },
      { kind: "unrecognized", organization: newer },
    ]);
  });

  it("does not block on organizations that are left or erased", () => {
    expect(deletionBlockers(preview({ leaving: [TEAM], erased: [TEAM] }))).toEqual([]);
  });
});

describe("emailMatches", () => {
  it("ignores case and surrounding space", () => {
    expect(emailMatches("  Ada@Example.com ", EMAIL)).toBe(true);
  });

  it("refuses a different or partial address, and an account with no address", () => {
    expect(emailMatches("ada@example.co", EMAIL)).toBe(false);
    expect(emailMatches("", EMAIL)).toBe(false);
    expect(emailMatches("", "")).toBe(false);
  });
});

describe("emailDiverges", () => {
  it("stays quiet while the typed text can still become the address", () => {
    expect(emailDiverges("", EMAIL)).toBe(false);
    expect(emailDiverges("Ada@ex", EMAIL)).toBe(false);
    expect(emailDiverges(EMAIL, EMAIL)).toBe(false);
  });

  it("flags text that has left the address behind", () => {
    expect(emailDiverges("adx", EMAIL)).toBe(true);
    expect(emailDiverges(`${EMAIL}m`, EMAIL)).toBe(true);
  });
});

describe("secondFactorCodeComplete", () => {
  it("needs six characters of an authenticator code and eight of a recovery code", () => {
    expect(secondFactorCodeComplete("12345", "totp")).toBe(false);
    expect(secondFactorCodeComplete(" 123456 ", "totp")).toBe(true);
    expect(secondFactorCodeComplete("abcd-ef", "recovery_code")).toBe(false);
    expect(secondFactorCodeComplete("abcd-efgh-ijkl", "recovery_code")).toBe(true);
  });
});

describe("canSubmitDeletion", () => {
  const submit = (previewOverrides = {}, formOverrides = {}) =>
    canSubmitDeletion({
      preview: preview(previewOverrides),
      accountEmail: EMAIL,
      form: form(formOverrides),
    });

  it("allows a complete form on an unblocked account", () => {
    expect(submit()).toBe(true);
  });

  it("stays closed while anything blocks the deletion, however complete the form", () => {
    expect(submit({ transferRequired: [TEAM] })).toBe(false);
    expect(submit({ lastSystemAdmin: true })).toBe(false);
    expect(submit({ passwordSet: false })).toBe(false);
  });

  it("needs the password and the typed email address", () => {
    expect(submit({}, { password: "" })).toBe(false);
    expect(submit({}, { confirmEmail: "" })).toBe(false);
    expect(submit({}, { confirmEmail: "someone@example.com" })).toBe(false);
  });

  it("needs a code only when the account has a second factor", () => {
    expect(submit({ secondFactorRequired: true })).toBe(false);
    expect(submit({ secondFactorRequired: true }, { secondFactorCode: "123456" })).toBe(true);
    expect(
      submit(
        { secondFactorRequired: true },
        { secondFactorCode: "123456", secondFactorMethod: "recovery_code" },
      ),
    ).toBe(false);
    expect(submit({ secondFactorRequired: false }, { secondFactorCode: "" })).toBe(true);
  });
});

describe("toDeleteAccountRequest", () => {
  it("sends the second factor only when the account has one", () => {
    expect(toDeleteAccountRequest(form({ secondFactorCode: "123456" }), preview())).toEqual({
      password: "hunter2",
      deleteAuthoredContent: false,
    });
    expect(
      toDeleteAccountRequest(
        form({
          secondFactorCode: " abcd-efgh-ijkl ",
          secondFactorMethod: "recovery_code",
          deleteAuthoredContent: true,
        }),
        preview({ secondFactorRequired: true }),
      ),
    ).toEqual({
      password: "hunter2",
      secondFactorCode: "abcd-efgh-ijkl",
      secondFactorMethod: "recovery_code",
      deleteAuthoredContent: true,
    });
  });

  it("never trims the password", () => {
    expect(toDeleteAccountRequest(form({ password: " spaced " }), preview()).password).toBe(
      " spaced ",
    );
  });
});

describe("erasure copy", () => {
  it("names the date while a grace period applies", () => {
    expect(erasureSummary(preview())).toBe(
      `Your account will be erased on ${formatDateLong(SCHEDULED_FOR)}. Until then, you can sign in and restore it.`,
    );
    expect(deletionScheduledNotice(SCHEDULED_FOR, 30)).toBe(
      `Your account is scheduled for deletion on ${formatDateLong(SCHEDULED_FOR)}. Sign in before then to restore it.`,
    );
  });

  it("promises no restore without a grace period", () => {
    expect(erasureSummary(preview({ graceDays: 0 }))).toBe(
      "Your account will be erased within the hour. This cannot be undone.",
    );
    expect(deletionScheduledNotice(SCHEDULED_FOR, 0)).toBe(
      "Your account is being deleted. This cannot be undone.",
    );
    expect(deletionScheduledNotice(null, 30)).toBe(
      "Your account is being deleted. This cannot be undone.",
    );
  });
});

describe("describeDeletionRefusal", () => {
  const describeRefusal = (error: unknown, secondFactorRequired = false) =>
    describeDeletionRefusal(error, { secondFactorRequired });

  it("names what was wrong when the proof of identity failed", () => {
    const error = refusal(Code.PermissionDenied, "reauth_failed");
    expect(describeRefusal(error)).toEqual({
      message: "The password is incorrect.",
      previewStale: false,
    });
    expect(describeRefusal(error, true)).toEqual({
      message: "The password or verification code is incorrect.",
      previewStale: false,
    });
  });

  it("reloads the preview when the server disagrees with it", () => {
    for (const reason of [
      "second_factor_required",
      "password_required",
      "organization_ownership_blocks_deletion",
      "directory_managed_account",
      "last_system_admin",
    ]) {
      const described = describeRefusal(refusal(Code.FailedPrecondition, reason));
      expect(described.previewStale, reason).toBe(true);
      expect(described.message, reason).not.toContain("internal detail");
    }
    expect(
      describeRefusal(refusal(Code.FailedPrecondition, "second_factor_required")).message,
    ).toBe("Enter a verification code to continue.");
  });

  it("asks to wait when attempts are throttled", () => {
    expect(describeRefusal(refusal(Code.ResourceExhausted))).toEqual({
      message: "Too many attempts. Wait a few minutes and try again.",
      previewStale: false,
    });
  });

  it("never shows the text of an unexpected failure", () => {
    const fallback = { message: "Could not delete your account. Try again.", previewStale: false };
    expect(describeRefusal(refusal(Code.PermissionDenied))).toEqual(fallback);
    expect(describeRefusal(refusal(Code.Internal))).toEqual(fallback);
    expect(describeRefusal(new Error("socket hang up"))).toEqual(fallback);
  });
});

describe("describeTransferRefusal", () => {
  it("explains a member who left and a transfer the server will not allow", () => {
    expect(describeTransferRefusal(refusal(Code.NotFound))).toBe(
      "That person is no longer a member. Choose someone else.",
    );
    expect(describeTransferRefusal(refusal(Code.PermissionDenied))).toContain(
      "Ownership could not be transferred.",
    );
  });

  it("falls back without leaking the failure", () => {
    expect(describeTransferRefusal(new Error("socket hang up"))).toBe(
      "Could not transfer ownership. Try again.",
    );
  });
});

describe("noticeShownUntil", () => {
  const now = new Date("2027-01-01T12:00:00Z");

  it("keeps the notice until the erasure date", () => {
    expect(noticeShownUntil(SCHEDULED_FOR, 30, now)).toEqual(SCHEDULED_FOR);
  });

  it("keeps a notice without a later date for a day", () => {
    const tomorrow = new Date("2027-01-02T12:00:00Z");
    expect(noticeShownUntil(null, 30, now)).toEqual(tomorrow);
    expect(noticeShownUntil(SCHEDULED_FOR, 0, now)).toEqual(tomorrow);
  });
});
