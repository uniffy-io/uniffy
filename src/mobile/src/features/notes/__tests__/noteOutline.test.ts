import { describe, expect, it } from "vitest";
import { bodyBelowTitle, parseHeadings } from "@features/notes/noteOutline";

describe("bodyBelowTitle", () => {
  it("drops a first heading that repeats the title", () => {
    expect(bodyBelowTitle("# Runbook\n\nText\n\n## Next", "Runbook")).toBe("Text\n\n## Next");
    expect(bodyBelowTitle("\n## runbook  \nText", " Runbook ")).toBe("Text");
    expect(bodyBelowTitle("# Runbook", "Runbook")).toBe("");
  });

  it("keeps every other start", () => {
    for (const body of ["# Runbook for all\nText", "Runbook\nText", "Text\n# Runbook", ""]) {
      expect(bodyBelowTitle(body, "Runbook")).toBe(body);
    }
  });

  it("keeps the indent of a first line of code", () => {
    expect(bodyBelowTitle("# Runbook\n\n    code", "Runbook")).toBe("    code");
  });

  it("leaves the outline in step with the body", () => {
    const body = bodyBelowTitle("# Runbook\n\n## One\n\n## Two", "Runbook");
    expect(parseHeadings(body).map((heading) => heading.text)).toEqual(["One", "Two"]);
  });
});
