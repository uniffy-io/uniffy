import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { create, type MessageInitShape } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import {
  AccountDeletionOrganizationOutcome as Outcome,
  GetAccountDeletionPreviewResponseSchema,
} from "@uniffy/proto/users/v1/users_pb";
import { DeletionReviewStep } from "@/features/settings/components/account-deletion/DeletionReviewStep";
import { summarizeDeletionPreview } from "@/features/settings/utils/accountDeletion";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/crypto/storageEncryption", () => ({
  ENCRYPTION_SEED_MISSING_EVENT: "seed-missing",
  ENCRYPTION_WIPING_EVENT: "wiping",
  forgetStorageKey: vi.fn(),
  isStorageEncryptionSupported: () => false,
  registerEncryptedDatabase: vi.fn(),
}));

function review(
  fields: MessageInitShape<typeof GetAccountDeletionPreviewResponseSchema>,
  deleteAuthoredContent = false,
): string {
  const preview = summarizeDeletionPreview(
    create(GetAccountDeletionPreviewResponseSchema, {
      graceDays: 14,
      scheduledFor: timestampFromDate(new Date("2027-01-13T09:00:00Z")),
      passwordSet: true,
      ...fields,
    }),
  );
  return renderToStaticMarkup(
    createElement(DeletionReviewStep, {
      preview,
      deleteAuthoredContent,
      onDeleteAuthoredContentChange: () => undefined,
    }),
  );
}

function checkbox(html: string): string {
  return html.match(/<input[^>]*type="checkbox"[^>]*>/)?.[0] ?? "";
}

const acme = { organizationId: "org-acme", name: "Acme", outcome: Outcome.LEFT };

beforeEach(() => setPreferredTimeZone("Europe/Sofia"));
afterEach(() => setPreferredTimeZone(null));

describe("DeletionReviewStep", () => {
  it("names the moment of the erasure with its zone", () => {
    expect(review({})).toContain("is erased on Jan 13, 2027, 11:00 AM GMT+2");
  });

  it("lists private projects and calendars among what goes, and says there is no export", () => {
    const html = review({});
    expect(html).toContain("Your private notes, files, projects, tasks and calendars");
    expect(html).toContain("There is no export step here.");
  });

  it("lists the organizations the person already left", () => {
    expect(review({})).not.toContain("You already left");
    const html = review({ formerOrganizationNames: ["Initech"] });
    expect(html).toContain("You already left");
    expect(html).toContain("Initech");
  });

  it("offers the choice about messages while it does something", () => {
    const input = checkbox(review({ organizations: [acme] }, true));
    expect(input).toContain("checked");
    expect(input).not.toContain("disabled");
  });

  it("disables and clears the choice when every organization keeps what members wrote", () => {
    const html = review({ organizations: [{ ...acme, authoredContentKept: true }] }, true);
    expect(checkbox(html)).toContain("disabled");
    expect(checkbox(html)).not.toContain("checked");
    expect(html).toContain("This does nothing for you. Acme keeps what members wrote.");
  });
});
