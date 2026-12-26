import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import {
  DELETION_UNSUPPORTED_MESSAGE,
  EMPTY_DELETION_FORM,
  canSubmitDeletion,
  deletionBlockers,
  deletionScheduledNotice,
  deletionUnconfirmed,
  deletionUnconfirmedNotice,
  deletionUnsupported,
  noticeShownUntil,
  describeDeletionRefusal,
  describeTransferRefusal,
  emailDiverges,
  emailMatches,
  erasureSummary,
  ownerListNote,
  secondFactorCodeComplete,
  toDeleteAccountRequest,
  type DeletionForm,
} from "@features/you/accountDeletionForm";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
  OwnerCandidate,
} from "@features/you/accountDeletionSerializer";
import { formatDeadline } from "@shared/lib/zonedTime";

const EMAIL = "ada@example.com";
const SCHEDULED_FOR = new Date(2027, 0, 13, 12);

const TEAM: DeletionOrganization = {
  id: "org-t",
  name: "Team",
  slug: "team",
  roleLabel: "Owner",
  isOwner: true,
  otherActiveMemberCount: 2,
  authoredContentKept: false,
  paidPlanEnds: false,
  integrationConnections: [],
};

function preview(overrides: Partial<AccountDeletionPreview> = {}): AccountDeletionPreview {
  return {
    leaving: [],
    erased: [],
    transferRequired: [],
    directoryManaged: [],
    unrecognized: [],
    formerOrganizationNames: [],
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
        preview({ leaving: [TEAM], secondFactorRequired: true }),
      ),
    ).toEqual({
      password: "hunter2",
      secondFactorCode: "abcd-efgh-ijkl",
      secondFactorMethod: "recovery_code",
      deleteAuthoredContent: true,
    });
  });

  it("drops the choice to delete messages when a reloaded preview no longer offers it", () => {
    const chosen = form({ deleteAuthoredContent: true });
    const kept = { ...TEAM, authoredContentKept: true };
    expect(toDeleteAccountRequest(chosen, preview({ leaving: [TEAM, kept] }))).toMatchObject({
      deleteAuthoredContent: true,
    });
    expect(toDeleteAccountRequest(chosen, preview({ leaving: [kept] }))).toMatchObject({
      deleteAuthoredContent: false,
    });
    expect(toDeleteAccountRequest(chosen, preview({ erased: [TEAM] }))).toMatchObject({
      deleteAuthoredContent: false,
    });
  });

  it("never trims the password", () => {
    expect(toDeleteAccountRequest(form({ password: " spaced " }), preview()).password).toBe(
      " spaced ",
    );
  });
});

describe("erasure copy", () => {
  it("names the moment while a grace period applies", () => {
    expect(erasureSummary(preview())).toBe(
      `If you delete your account now, it will be erased on ${formatDeadline(SCHEDULED_FOR)}. Until then, you can sign in and restore it.`,
    );
    expect(deletionScheduledNotice(SCHEDULED_FOR, 30)).toBe(
      `Your account is scheduled for deletion on ${formatDeadline(SCHEDULED_FOR)}. Sign in before then to restore it.`,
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
      message: "The password or verification code is incorrect. Each code works only once.",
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
  });

  it("does not ask for another try on a server that cannot delete accounts", () => {
    expect(describeRefusal(refusal(Code.Unimplemented))).toEqual({
      message: DELETION_UNSUPPORTED_MESSAGE,
      previewStale: false,
    });
  });
});

describe("deletionUnsupported", () => {
  it("is true only when the server does not know the request", () => {
    expect(deletionUnsupported(refusal(Code.Unimplemented))).toBe(true);
    expect(deletionUnsupported(refusal(Code.Unavailable))).toBe(false);
    expect(deletionUnsupported(new Error("socket hang up"))).toBe(false);
  });
});

describe("deletionUnconfirmed", () => {
  it("holds when no answer arrived", () => {
    for (const code of [Code.DeadlineExceeded, Code.Unavailable, Code.Canceled, Code.Unknown]) {
      expect(deletionUnconfirmed(refusal(code)), Code[code]).toBe(true);
    }
    expect(deletionUnconfirmed(new TypeError("Network request failed"))).toBe(true);
  });

  it("holds for a dead session, which a second try meets after a lost answer", () => {
    expect(deletionUnconfirmed(refusal(Code.Unauthenticated))).toBe(true);
  });

  it("does not hold when the server refused", () => {
    for (const code of [
      Code.PermissionDenied,
      Code.FailedPrecondition,
      Code.ResourceExhausted,
      Code.Unimplemented,
      Code.Internal,
    ]) {
      expect(deletionUnconfirmed(refusal(code)), Code[code]).toBe(false);
    }
    expect(deletionUnconfirmed(refusal(Code.Unknown, "reauth_failed"))).toBe(false);
  });
});

describe("deletionUnconfirmedNotice", () => {
  it("claims neither outcome and says how to find out", () => {
    for (const graceDays of [14, 0]) {
      expect(deletionUnconfirmedNotice(graceDays)).toContain("may have gone through");
      expect(deletionUnconfirmedNotice(graceDays)).toContain("Sign in to find out.");
    }
  });

  it("offers a restore only while a grace period applies", () => {
    expect(deletionUnconfirmedNotice(14)).toContain("you can restore it");
    expect(deletionUnconfirmedNotice(0)).not.toContain("restore");
  });
});

describe("ownerListNote", () => {
  const someone: OwnerCandidate = {
    userId: "u-1",
    name: "Amy",
    email: "amy@example.com",
    roleLabel: "Admin",
  };
  const note = (candidates: OwnerCandidate[], partial: boolean, searching = false) =>
    ownerListNote({ candidates, partial }, { searching });

  it("says nothing when every member is listed", () => {
    expect(note([someone], false)).toBeNull();
    expect(note([someone], false, true)).toBeNull();
  });

  it("points to the search while the list is partial, with or without rows", () => {
    expect(note([someone], true)).toContain("only some of the members. Search by name or email");
    expect(note([], true)).toContain("loaded so far can take over now. Search by name or email");
    expect(note([someone], true, true)).toContain("Type more of the name");
    expect(note([], true, true)).toContain("Type more of the name");
  });

  it("says there is nobody only when the whole roster was read", () => {
    expect(note([], false)).toBe("No other member can take over now.");
    expect(note([], false, true)).toBe("Nobody who matches can take over now.");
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
