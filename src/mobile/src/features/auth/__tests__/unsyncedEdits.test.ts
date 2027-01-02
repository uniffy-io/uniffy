import { expect, it } from "vitest";
import type { KeptText } from "@core/auth/sessionEvents";
import type { OrganizationSummary } from "@features/auth/organizationSerializer";
import { describeUnsynced } from "@features/auth/unsyncedEdits";

const ORGANIZATIONS = [
  { id: "acme", name: "Acme", slug: "acme", suspended: false },
  { id: "globex", name: "Globex", slug: "globex", suspended: false },
] as OrganizationSummary[];
const note: KeptText = { organizationId: "acme", kind: "note" };
const description: KeptText = { organizationId: "acme", kind: "description" };

const describe = (
  organizationIds: string[],
  keptTexts: KeptText[],
  organizations: OrganizationSummary[] | null = ORGANIZATIONS,
) =>
  describeUnsynced({ organizationIds, keptTexts }, organizations, "acme", {
    action: "Signing out",
    alternative: "sign out to delete them",
    discardLabel: "Discard and sign out",
  });

it.each([
  [[note], "Signing out deletes a new note that was never created."],
  [[note, note], "Signing out deletes 2 new notes that were never created."],
  [[description], "Signing out deletes a description that was never saved."],
  [
    [note, description],
    "Signing out deletes a new note that was never created and a description that was never saved.",
  ],
  [
    [{ ...note, organizationId: "globex" }],
    "Signing out deletes a new note that was never created in Globex.",
  ],
])("says which text nobody saved would be lost", (kept, message) => {
  expect(describe([], kept)).toEqual({ title: "Unsaved text", message, switchTarget: null });
});

it("offers the organization whose edits save by themselves, and adds the kept text", () => {
  expect(describe(["globex"], [])).toMatchObject({
    title: "Unsaved edits",
    message:
      "Edits in Globex are not saved yet. Open Globex to finish saving them, or sign out to delete them.",
    switchTarget: { id: "globex" },
  });
  expect(describe(["acme"], [note]).message).toBe(
    "Edits in Acme are not saved yet. Signing out deletes them. Signing out also deletes a new note that was never created.",
  );
});

it("claims nothing it does not know when the check failed or no names came", () => {
  const generic = "Some edits on this device are not saved yet. Signing out deletes them.";
  expect(describe([], []).message).toBe(generic);
  expect(describe(["acme"], [], null).message).toBe(generic);
  expect(describe([], [note], null).message).toBe(
    "Signing out deletes a new note that was never created.",
  );
});
