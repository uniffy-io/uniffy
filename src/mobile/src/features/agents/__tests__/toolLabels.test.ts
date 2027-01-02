import { describe, expect, it } from "vitest";
import { rememberToolLabels, toolActionLabel } from "@features/agents/toolLabels";

describe("toolActionLabel", () => {
  it("makes words of the wire name until the catalog is there", () => {
    expect(toolActionLabel("notes-create_note")).toBe("Create Note");
  });

  it("says what a lone verb acts on", () => {
    expect(toolActionLabel("cron.delete")).toBe("Cron Delete");
    expect(toolActionLabel("tool")).toBe("Tool");
  });

  it("takes the name of the catalog", () => {
    rememberToolLabels([{ name: "cron.delete", displayName: "Delete Scheduled Task" }]);
    expect(toolActionLabel("cron-delete")).toBe("Delete Scheduled Task");
  });
});
