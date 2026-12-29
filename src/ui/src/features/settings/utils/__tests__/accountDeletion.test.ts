import { describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Code, ConnectError } from "@connectrpc/connect";
import {
  AccountDeletionOrganizationOutcome as Outcome,
  AccountDeletionOrganizationSchema,
  GetAccountDeletionPreviewResponseSchema,
} from "@uniffy/proto/users/v1/users_pb";
import {
  authoredContentChoice,
  deletionRefusal,
  directoryWayOut,
  isDeletionBlocked,
  isDeletionConfirmed,
  leavingDescription,
  organizationNotes,
  orderTransfers,
  summarizeDeletionPreview,
} from "@/features/settings/utils/accountDeletion";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

function preview(fields: MessageInitShape<typeof GetAccountDeletionPreviewResponseSchema> = {}) {
  return summarizeDeletionPreview(
    create(GetAccountDeletionPreviewResponseSchema, {
      graceDays: 30,
      scheduledFor: timestampFromDate(new Date("2027-01-13T09:00:00Z")),
      passwordSet: true,
      ...fields,
    }),
  );
}

function organization(
  slug: string,
  outcome: Outcome,
  otherActiveMemberCount = 0,
  fields: MessageInitShape<typeof AccountDeletionOrganizationSchema> = {},
) {
  return {
    organizationId: `org-${slug}`,
    name: slug,
    slug,
    role: outcome === Outcome.LEFT ? "MEMBER" : "OWNER",
    outcome,
    otherActiveMemberCount,
    ...fields,
  };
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

describe("summarizeDeletionPreview", () => {
  it("groups the organizations by what happens to them", () => {
    const summary = preview({
      organizations: [
        organization("acme", Outcome.LEFT, 4),
        organization("solo", Outcome.DELETED),
        organization("globex", Outcome.TRANSFER_REQUIRED, 2),
        organization("initech", Outcome.LEFT, 1),
      ],
    });

    expect(summary.leaving.map((entry) => entry.slug)).toEqual(["acme", "initech"]);
    expect(summary.deleted.map((entry) => entry.slug)).toEqual(["solo"]);
    expect(summary.transferRequired).toEqual([
      {
        id: "org-globex",
        name: "globex",
        slug: "globex",
        isOwner: true,
        otherActiveMemberCount: 2,
        authoredContentKept: false,
        paidPlanEnds: false,
        integrationConnections: [],
      },
    ]);
  });

  it("carries what the deletion means inside each organization", () => {
    const summary = preview({
      organizations: [
        organization("acme", Outcome.LEFT, 4, {
          authoredContentKept: true,
          integrationConnections: ["GitHub"],
        }),
        organization("solo", Outcome.DELETED, 0, {
          paidPlanEnds: true,
          integrationConnections: ["GitHub"],
        }),
      ],
      formerOrganizationNames: ["Initech", "Initech"],
    });

    expect(summary.leaving[0]).toMatchObject({
      isOwner: false,
      authoredContentKept: true,
      integrationConnections: ["GitHub"],
    });
    // The connection goes with the organization, so it does not keep working.
    expect(summary.deleted[0]).toMatchObject({ paidPlanEnds: true, integrationConnections: [] });
    expect(summary.formerOrganizationNames).toEqual(["Initech", "Initech"]);
  });

  it("carries the schedule and what the request needs", () => {
    expect(preview({ secondFactorRequired: true })).toMatchObject({
      graceDays: 30,
      scheduledFor: "2027-01-13T09:00:00.000Z",
      secondFactorRequired: true,
      passwordSet: true,
      lastSystemAdmin: false,
    });
  });

  it("leaves the date empty when the server names none", () => {
    expect(preview({ scheduledFor: undefined, graceDays: 0 })).toMatchObject({
      graceDays: 0,
      scheduledFor: null,
    });
  });
});

describe("organizationNotes", () => {
  it("says nothing about an organization with nothing special", () => {
    const [plain] = preview({ organizations: [organization("acme", Outcome.LEFT, 4)] }).leaving;
    expect(organizationNotes(plain)).toEqual([]);
  });

  it("names the plan that ends, what is kept and the connections that keep working", () => {
    const summary = preview({
      organizations: [
        organization("acme", Outcome.LEFT, 4, {
          authoredContentKept: true,
          integrationConnections: ["GitHub", "Linear"],
        }),
        organization("solo", Outcome.DELETED, 0, { paidPlanEnds: true }),
      ],
    });

    expect(organizationNotes(summary.leaving[0])).toEqual([
      "Keeps your messages and comments, whatever you choose below.",
      "Connections that keep working with your own credential until somebody removes them: GitHub and Linear.",
    ]);
    expect(organizationNotes(summary.deleted[0])).toEqual([
      "Its paid plan ends when you confirm. Restoring your account does not bring the plan back.",
    ]);
  });
});

describe("leavingDescription", () => {
  const leaving = (kept: boolean) =>
    leavingDescription(
      preview({
        organizations: [organization("acme", Outcome.LEFT, 4, { authoredContentKept: kept })],
      }),
    );

  it("names the choice to delete messages only where that choice does something", () => {
    expect(leaving(false)).toContain("unless you choose to delete them below");
    expect(leaving(true)).not.toContain("unless");
  });
});

describe("authoredContentChoice", () => {
  const keeps = { authoredContentKept: true };

  it("is offered while an organization that stays would delete something", () => {
    const choice = authoredContentChoice(
      preview({
        organizations: [
          organization("acme", Outcome.LEFT, 4, keeps),
          organization("globex", Outcome.TRANSFER_REQUIRED, 2),
        ],
      }),
    );

    expect(choice.available).toBe(true);
    expect(choice.description).toContain("This does nothing in acme,");
  });

  it("is withdrawn when every organization that stays keeps what members wrote", () => {
    const choice = authoredContentChoice(
      preview({
        organizations: [
          organization("acme", Outcome.LEFT, 4, keeps),
          organization("globex", Outcome.LEFT, 2, keeps),
          // Everything in it goes anyway, so it does not make the choice worth offering.
          organization("solo", Outcome.DELETED),
        ],
      }),
    );

    expect(choice).toEqual({
      available: false,
      description: "This does nothing for you. acme and globex keep what members wrote.",
    });
  });

  it("is withdrawn when no organization stays", () => {
    expect(
      authoredContentChoice(
        preview({
          organizations: [organization("solo", Outcome.DELETED)],
          formerOrganizationNames: ["Initech"],
        }),
      ).available,
    ).toBe(false);
  });
});

describe("directoryWayOut", () => {
  it("tells a member about removal and about leaving", () => {
    const { directoryManaged } = preview({
      organizations: [organization("corp", Outcome.DIRECTORY_MANAGED, 40, { role: "MEMBER" })],
    });
    expect(directoryWayOut(directoryManaged)).toBe(
      "An administrator can remove you, in the directory or in Uniffy. You can also leave yourself under Settings, Organization.",
    );
  });

  it("tells an owner to hand the organization over first", () => {
    const { directoryManaged } = preview({
      organizations: [
        organization("corp", Outcome.DIRECTORY_MANAGED, 40, { role: "MEMBER" }),
        organization("globex", Outcome.DIRECTORY_MANAGED, 2, { role: "OWNER" }),
      ],
    });
    expect(directoryWayOut(directoryManaged)).toContain(
      "An owner can do neither, and you own globex.",
    );
  });
});

describe("isDeletionBlocked", () => {
  it("lets an account through that only leaves or takes its own organizations with it", () => {
    expect(
      isDeletionBlocked(
        preview({
          organizations: [
            organization("acme", Outcome.LEFT, 4),
            organization("solo", Outcome.DELETED),
          ],
        }),
      ),
    ).toBe(false);
  });

  it("blocks while an organization still needs a new owner", () => {
    expect(
      isDeletionBlocked(
        preview({ organizations: [organization("globex", Outcome.TRANSFER_REQUIRED, 2)] }),
      ),
    ).toBe(true);
  });

  it("blocks while an organization's directory manages the account", () => {
    const summary = preview({
      organizations: [
        organization("acme", Outcome.LEFT, 4),
        organization("corp", Outcome.DIRECTORY_MANAGED, 40),
      ],
    });

    expect(summary.directoryManaged.map((entry) => entry.slug)).toEqual(["corp"]);
    expect(summary.leaving.map((entry) => entry.slug)).toEqual(["acme"]);
    expect(isDeletionBlocked(summary)).toBe(true);
  });

  it("blocks on an outcome this build does not know instead of reading it as leaving", () => {
    const summary = preview({
      organizations: [organization("future", 99 as Outcome, 2)],
    });

    expect(summary.leaving).toEqual([]);
    expect(summary.unrecognized.map((entry) => entry.slug)).toEqual(["future"]);
    expect(isDeletionBlocked(summary)).toBe(true);
  });

  it("blocks the only platform operator and an account without a password", () => {
    expect(isDeletionBlocked(preview({ lastSystemAdmin: true }))).toBe(true);
    expect(isDeletionBlocked(preview({ passwordSet: false }))).toBe(true);
  });
});

describe("orderTransfers", () => {
  it("puts the tab's organization first and keeps the server's order for the rest", () => {
    const { transferRequired } = preview({
      organizations: [
        organization("acme", Outcome.TRANSFER_REQUIRED, 1),
        organization("globex", Outcome.TRANSFER_REQUIRED, 1),
        organization("initech", Outcome.TRANSFER_REQUIRED, 1),
      ],
    });

    expect(orderTransfers(transferRequired, "org-globex").map((entry) => entry.slug)).toEqual([
      "globex",
      "acme",
      "initech",
    ]);
    expect(orderTransfers(transferRequired, null).map((entry) => entry.slug)).toEqual([
      "acme",
      "globex",
      "initech",
    ]);
  });
});

describe("isDeletionConfirmed", () => {
  const account = { email: "Eve@Uniffy.io", secondFactorRequired: false };

  it("needs the password and the account's email typed out", () => {
    expect(
      isDeletionConfirmed({ password: "", code: "", typedEmail: "eve@uniffy.io" }, account),
    ).toBe(false);
    expect(
      isDeletionConfirmed({ password: "pw", code: "", typedEmail: "eve@uniffy" }, account),
    ).toBe(false);
    expect(isDeletionConfirmed({ password: "pw", code: "", typedEmail: "" }, account)).toBe(false);
    expect(
      isDeletionConfirmed({ password: "pw", code: "", typedEmail: " eve@uniffy.io " }, account),
    ).toBe(true);
  });

  it("needs a code as well when the account has two-factor authentication", () => {
    const protectedAccount = { ...account, secondFactorRequired: true };
    const typed = { password: "pw", typedEmail: "eve@uniffy.io" };
    expect(isDeletionConfirmed({ ...typed, code: "  " }, protectedAccount)).toBe(false);
    expect(isDeletionConfirmed({ ...typed, code: "123456" }, protectedAccount)).toBe(true);
  });
});

describe("deletionRefusal", () => {
  const plain = { secondFactorRequired: false };

  it("keeps a wrong password on the step with its own wording", () => {
    const wrong = refusal(
      Code.PermissionDenied,
      "The password or verification code is incorrect",
      "reauth_failed",
    );
    expect(deletionRefusal(wrong, plain)).toEqual({
      kind: "credentials",
      message: "That password is incorrect.",
    });
    expect(deletionRefusal(wrong, { secondFactorRequired: true })).toEqual({
      kind: "credentials",
      message: "The password or verification code is incorrect. Each code works only once.",
    });
  });

  it("does not read an untyped permission refusal as a wrong password", () => {
    expect(deletionRefusal(refusal(Code.PermissionDenied, "not allowed"), plain)).toEqual({
      kind: "other",
      message: "You do not have permission to perform this action.",
    });
  });

  it("asks for the code the server demands", () => {
    expect(
      deletionRefusal(
        refusal(
          Code.FailedPrecondition,
          "A verification code is required",
          "second_factor_required",
        ),
        plain,
      ),
    ).toEqual({
      kind: "second-factor-required",
      message: "Enter a verification code to continue.",
    });
  });

  it.each([
    "organization_ownership_blocks_deletion",
    "directory_managed_account",
    "last_system_admin",
    "password_required",
  ])("sends %s back to the blockers", (reason) => {
    expect(deletionRefusal(refusal(Code.FailedPrecondition, "blocked", reason), plain)).toEqual({
      kind: "blocked",
      message: null,
    });
  });

  it("names throttling and stays quiet about a session that already ended", () => {
    expect(deletionRefusal(refusal(Code.ResourceExhausted, "slow down"), plain)).toEqual({
      kind: "throttled",
      message: "Too many attempts. Wait a few minutes and try again.",
    });
    expect(deletionRefusal(refusal(Code.Unauthenticated, "expired"), plain)).toEqual({
      kind: "signed-out",
      message: null,
    });
  });

  it("falls back to the shared copy for anything else", () => {
    expect(deletionRefusal(refusal(Code.Internal, "boom"), plain)).toEqual({
      kind: "other",
      message: "Something went wrong on our end. Please try again shortly.",
    });
  });

  it.each([
    ["a deadline", new ConnectError("the operation timed out", Code.DeadlineExceeded)],
    ["a dropped connection", ConnectError.from(new TypeError("Failed to fetch"))],
    ["a gateway", new ConnectError("HTTP 503", Code.Unavailable)],
    ["something that is no answer of the server", "not an error"],
  ])("does not say that nothing happened after %s", (_case, lost) => {
    expect(deletionRefusal(lost, plain)).toEqual({
      kind: "unconfirmed",
      message:
        "No answer came back, so your account may already be scheduled for deletion. Sign out and sign in again to find out.",
    });
  });
});
