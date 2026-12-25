import { describe, expect, it } from "vitest";
import {
  authoredContentChoice,
  directoryNotice,
  keptConnections,
  leavingNote,
  paidPlanNote,
} from "@features/you/accountDeletionReview";
import type {
  AccountDeletionPreview,
  DeletionOrganization,
} from "@features/you/accountDeletionSerializer";

function organization(overrides: Partial<DeletionOrganization> = {}): DeletionOrganization {
  return {
    id: "org-a",
    name: "Acme",
    slug: "acme",
    roleLabel: "Member",
    isOwner: false,
    otherActiveMemberCount: 3,
    authoredContentKept: false,
    paidPlanEnds: false,
    integrationConnections: [],
    ...overrides,
  };
}

function preview(overrides: Partial<AccountDeletionPreview> = {}): AccountDeletionPreview {
  return {
    leaving: [],
    erased: [],
    transferRequired: [],
    directoryManaged: [],
    unrecognized: [],
    formerOrganizationNames: [],
    graceDays: 14,
    scheduledFor: new Date("2027-01-13T09:30:00Z"),
    secondFactorRequired: false,
    passwordSet: true,
    lastSystemAdmin: false,
    ...overrides,
  };
}

const ACME = organization();
const GLOBEX = organization({ id: "org-g", name: "Globex", authoredContentKept: true });
const INITECH = organization({ id: "org-i", name: "Initech", authoredContentKept: true });

describe("authoredContentChoice", () => {
  it("offers the choice while an organization would delete what the person wrote", () => {
    const choice = authoredContentChoice(preview({ leaving: [ACME] }));
    expect(choice?.offered).toBe(true);
    expect(choice?.note).toMatch(/^Shared documents and projects stay/);
    expect(choice?.note).toContain("until your account is erased");
  });

  it("names the organizations where the choice does nothing", () => {
    const choice = authoredContentChoice(
      preview({ leaving: [ACME, GLOBEX], transferRequired: [INITECH] }),
    );
    expect(choice?.offered).toBe(true);
    expect(choice?.note).toMatch(/^This does nothing in Globex and Initech\. /);
  });

  it("explains instead of offering when every organization keeps the content", () => {
    const one = authoredContentChoice(preview({ leaving: [GLOBEX] }));
    expect(one?.offered).toBe(false);
    expect(one?.note).toMatch(/^Globex keeps the messages and comments of its members\./);
    const two = authoredContentChoice(preview({ leaving: [GLOBEX, INITECH] }));
    expect(two?.note).toMatch(/^Globex and Initech keep the messages and comments/);
  });

  it("means nothing when no organization goes on without the person", () => {
    expect(
      authoredContentChoice(preview({ erased: [ACME], formerOrganizationNames: ["Hooli"] })),
    ).toBeNull();
  });
});

describe("leavingNote", () => {
  it("mentions the choice only when it is offered", () => {
    expect(leavingNote(preview({ leaving: [ACME] }))).toContain("unless you choose below");
    expect(leavingNote(preview({ leaving: [GLOBEX] }))).not.toContain("unless");
  });
});

describe("directoryNotice", () => {
  it("sends a member to an administrator", () => {
    expect(directoryNotice(ACME)).toContain("Ask an administrator to remove you, in the directory");
    expect(directoryNotice(ACME)).not.toContain("new owner");
  });

  it("tells an owner, whom nobody can remove, to hand over first", () => {
    expect(directoryNotice(organization({ isOwner: true }))).toContain(
      "it needs a new owner first",
    );
  });
});

describe("keptConnections", () => {
  it("lists connections of organizations that go on, never of an erased one", () => {
    expect(
      keptConnections(
        preview({
          leaving: [organization({ integrationConnections: ["GitHub", "Linear"] })],
          transferRequired: [organization({ name: "Team", integrationConnections: ["GitHub"] })],
          erased: [organization({ name: "Solo", integrationConnections: ["GitHub"] })],
        }),
      ),
    ).toEqual([
      { name: "GitHub", organizationName: "Acme" },
      { name: "Linear", organizationName: "Acme" },
      { name: "GitHub", organizationName: "Team" },
    ]);
  });
});

describe("paidPlanNote", () => {
  const paid = organization({ paidPlanEnds: true });

  it("says that the plan ends for good", () => {
    expect(paidPlanNote(paid, preview())).toBe(
      "Its paid plan ends as soon as you confirm. Restoring your account does not bring the plan back.",
    );
  });

  it("does not mention a restore that cannot happen", () => {
    expect(paidPlanNote(paid, preview({ graceDays: 0 }))).toBe(
      "Its paid plan ends as soon as you confirm.",
    );
  });

  it("stays silent without a paid plan, as on a server without billing", () => {
    expect(paidPlanNote(organization(), preview())).toBeNull();
  });
});
