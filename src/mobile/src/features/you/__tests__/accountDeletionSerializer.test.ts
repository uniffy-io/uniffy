import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { MemberInfoSchema, OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import { ListMembersResponseSchema } from "@uniffy/proto/organizations/v1/organizations_pb";
import {
  AccountDeletionOrganizationOutcome,
  AccountDeletionOrganizationSchema,
  DeleteMyAccountResponseSchema,
  GetAccountDeletionPreviewResponseSchema,
} from "@uniffy/proto/users/v1/users_pb";
import { describe, expect, it } from "vitest";
import {
  toAccountDeletionPreview,
  toOwnerCandidateList,
  toScheduledDate,
} from "@features/you/accountDeletionSerializer";

function organization(
  organizationId: string,
  name: string,
  role: string,
  outcome: AccountDeletionOrganizationOutcome,
  otherActiveMemberCount = 0,
) {
  return create(AccountDeletionOrganizationSchema, {
    organizationId,
    name,
    slug: name.toLowerCase(),
    role,
    outcome,
    otherActiveMemberCount,
  });
}

function member(
  userId: string,
  displayName: string,
  role: OrganizationRole,
  { isActive = true, accountActive = true, email = `${userId}@example.com` } = {},
) {
  return create(MemberInfoSchema, { userId, displayName, email, role, isActive, accountActive });
}

describe("toAccountDeletionPreview", () => {
  it("groups organizations by what deleting the account does to them", () => {
    const preview = toAccountDeletionPreview(
      create(GetAccountDeletionPreviewResponseSchema, {
        organizations: [
          organization("org-a", "Acme", "MEMBER", AccountDeletionOrganizationOutcome.LEFT, 4),
          organization("org-s", "Solo", "OWNER", AccountDeletionOrganizationOutcome.DELETED),
          organization(
            "org-t",
            "Team",
            "OWNER",
            AccountDeletionOrganizationOutcome.TRANSFER_REQUIRED,
            2,
          ),
          organization("org-g", "Globex", "ADMIN", AccountDeletionOrganizationOutcome.LEFT, 9),
        ],
      }),
    );

    expect(preview.leaving).toMatchObject([
      { id: "org-a", name: "Acme", slug: "acme", roleLabel: "Member", otherActiveMemberCount: 4 },
      {
        id: "org-g",
        name: "Globex",
        roleLabel: "Admin",
        isOwner: false,
        otherActiveMemberCount: 9,
      },
    ]);
    expect(preview.erased).toMatchObject([
      { id: "org-s", name: "Solo", slug: "solo", roleLabel: "Owner", otherActiveMemberCount: 0 },
    ]);
    expect(preview.transferRequired).toMatchObject([
      { id: "org-t", name: "Team", slug: "team", isOwner: true, otherActiveMemberCount: 2 },
    ]);
  });

  it("carries what the deletion means inside each organization", () => {
    const preview = toAccountDeletionPreview(
      create(GetAccountDeletionPreviewResponseSchema, {
        organizations: [
          {
            organizationId: "org-a",
            outcome: AccountDeletionOrganizationOutcome.LEFT,
            authoredContentKept: true,
            integrationConnections: ["GitHub"],
          },
          {
            organizationId: "org-s",
            outcome: AccountDeletionOrganizationOutcome.DELETED,
            paidPlanEnds: true,
          },
        ],
        formerOrganizationNames: ["Initech", "Initech"],
      }),
    );
    expect(preview.leaving).toMatchObject([
      { authoredContentKept: true, paidPlanEnds: false, integrationConnections: ["GitHub"] },
    ]);
    expect(preview.erased).toMatchObject([
      { authoredContentKept: false, paidPlanEnds: true, integrationConnections: [] },
    ]);
    expect(preview.formerOrganizationNames).toEqual(["Initech", "Initech"]);
  });

  it("keeps a directory managed organization apart so it can block the request", () => {
    const preview = toAccountDeletionPreview(
      create(GetAccountDeletionPreviewResponseSchema, {
        organizations: [
          organization(
            "org-d",
            "Corp",
            "MEMBER",
            AccountDeletionOrganizationOutcome.DIRECTORY_MANAGED,
            40,
          ),
        ],
      }),
    );
    expect(preview.directoryManaged.map((item) => item.id)).toEqual(["org-d"]);
    expect(preview.leaving).toEqual([]);
  });

  it("reads an outcome it does not know as unrecognized, never as leaving or erased", () => {
    const preview = toAccountDeletionPreview(
      create(GetAccountDeletionPreviewResponseSchema, {
        organizations: [
          organization(
            "org-u",
            "Unknown",
            "MEMBER",
            AccountDeletionOrganizationOutcome.UNSPECIFIED,
          ),
          organization("org-n", "Newer", "MEMBER", 99 as AccountDeletionOrganizationOutcome),
        ],
      }),
    );
    expect(preview.unrecognized.map((item) => item.id)).toEqual(["org-u", "org-n"]);
    expect(preview.leaving).toEqual([]);
    expect(preview.erased).toEqual([]);
    expect(preview.transferRequired).toEqual([]);
  });

  it("carries the erasure date and what the request needs", () => {
    const scheduledFor = new Date("2027-01-13T09:30:00Z");
    const preview = toAccountDeletionPreview(
      create(GetAccountDeletionPreviewResponseSchema, {
        graceDays: 30,
        scheduledFor: timestampFromDate(scheduledFor),
        secondFactorRequired: true,
        passwordSet: true,
        lastSystemAdmin: true,
      }),
    );
    expect(preview).toMatchObject({
      graceDays: 30,
      scheduledFor,
      secondFactorRequired: true,
      passwordSet: true,
      lastSystemAdmin: true,
    });
  });

  it("leaves the date empty when the server sent none", () => {
    expect(
      toAccountDeletionPreview(create(GetAccountDeletionPreviewResponseSchema)).scheduledFor,
    ).toBeNull();
  });
});

describe("toScheduledDate", () => {
  it("reads the date the server scheduled the erasure for", () => {
    const scheduledFor = new Date("2027-01-13T09:30:00Z");
    expect(
      toScheduledDate(
        create(DeleteMyAccountResponseSchema, { scheduledFor: timestampFromDate(scheduledFor) }),
      ),
    ).toEqual(scheduledFor);
    expect(toScheduledDate(create(DeleteMyAccountResponseSchema))).toBeNull();
  });
});

describe("toOwnerCandidateList", () => {
  type Member = ReturnType<typeof member>;
  const page = (members: Member[], totalCount = members.length) =>
    create(ListMembersResponseSchema, { members, pagination: { totalCount } });
  const list = (members: Member[], { admins = [] as Member[], totalCount = members.length } = {}) =>
    toOwnerCandidateList({ admins: page(admins), members: page(members, totalCount) }, "u-me");

  it("offers members other than the caller whose account can act, admins first", () => {
    const { candidates, partial } = list([
      member("u-zed", "Zed", OrganizationRole.MEMBER),
      member("u-me", "Me", OrganizationRole.OWNER),
      member("u-gone", "Gone", OrganizationRole.ADMIN, { isActive: false }),
      member("u-locked", "Locked", OrganizationRole.ADMIN, { accountActive: false }),
      member("u-amy", "Amy", OrganizationRole.MEMBER),
      member("u-bob", "Bob", OrganizationRole.ADMIN),
    ]);
    expect(candidates.map((candidate) => [candidate.userId, candidate.roleLabel])).toEqual([
      ["u-bob", "Admin"],
      ["u-amy", "Member"],
      ["u-zed", "Member"],
    ]);
    expect(partial).toBe(false);
  });

  it("shows an early admin the first page of members does not reach", () => {
    const { candidates, partial } = list([member("u-new", "New", OrganizationRole.MEMBER)], {
      admins: [member("u-early", "Early", OrganizationRole.ADMIN)],
      totalCount: 900,
    });
    expect(candidates.map((candidate) => candidate.userId)).toEqual(["u-early", "u-new"]);
    expect(partial).toBe(true);
  });

  it("lists a member once when both pages hold them, and counts them once", () => {
    const bob = member("u-bob", "Bob", OrganizationRole.ADMIN);
    const amy = member("u-amy", "Amy", OrganizationRole.MEMBER);
    const complete = list([bob, amy], { admins: [bob] });
    expect(complete.candidates.map((candidate) => candidate.userId)).toEqual(["u-bob", "u-amy"]);
    expect(complete.partial).toBe(false);
    expect(list([bob, amy], { admins: [bob], totalCount: 3 }).partial).toBe(true);
  });

  it("stays partial when the loaded accounts are all locked", () => {
    const locked = member("u-locked", "Locked", OrganizationRole.ADMIN, { accountActive: false });
    expect(list([locked], { admins: [locked], totalCount: 80 })).toEqual({
      candidates: [],
      partial: true,
    });
  });

  it("falls back to the email for a member without a name", () => {
    const { candidates } = list([
      member("u-1", "", OrganizationRole.MEMBER, { email: "one@example.com" }),
    ]);
    expect(candidates).toEqual([
      {
        userId: "u-1",
        name: "one@example.com",
        email: "one@example.com",
        avatarUrl: undefined,
        roleLabel: "Member",
      },
    ]);
  });
});
