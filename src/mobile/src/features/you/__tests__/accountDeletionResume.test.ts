import { describe, expect, it } from "vitest";
import {
  resumeAccountDeletionIn,
  takeAccountDeletionResume,
} from "@features/you/accountDeletionResume";

describe("takeAccountDeletionResume", () => {
  it("reopens the flow once, for the organization it switched to", () => {
    resumeAccountDeletionIn("org-a");
    expect(takeAccountDeletionResume("org-a")).toBe(true);
    expect(takeAccountDeletionResume("org-a")).toBe(false);
  });

  it("drops the request when the session lands in another organization", () => {
    resumeAccountDeletionIn("org-a");
    expect(takeAccountDeletionResume("org-b")).toBe(false);
    expect(takeAccountDeletionResume("org-a")).toBe(false);
  });

  it("does nothing when no switch was asked for or it was withdrawn", () => {
    expect(takeAccountDeletionResume(null)).toBe(false);
    resumeAccountDeletionIn("org-a");
    resumeAccountDeletionIn(null);
    expect(takeAccountDeletionResume("org-a")).toBe(false);
  });
});
