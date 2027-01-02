import { describe, expect, it } from "vitest";
import { NO_FILTERS, filterCount, filterLine, withFilters } from "@features/search/searchFilters";
import { parseSearchQuery } from "@features/search/searchQuery";

describe("search filters", () => {
  it("adds the chosen ones to the typed ones, once each", () => {
    const parsed = parseSearchQuery("plan tag:design");
    const narrowed = withFilters(parsed, { mine: true, tags: ["design", "q3"] });
    expect(narrowed).toMatchObject({ text: "plan", tags: ["design", "q3"], myContentOnly: true });
    expect(filterLine(narrowed)).toBe("Only what you made \u00b7 Tag design \u00b7 Tag q3");
  });

  it("changes nothing without a choice", () => {
    const parsed = parseSearchQuery("is:mine plan");
    expect(withFilters(parsed, NO_FILTERS)).toEqual(parsed);
    expect(filterCount(NO_FILTERS)).toBe(0);
  });

  it("counts every tag", () => {
    expect(filterCount({ mine: true, tags: ["a", "b"] })).toBe(3);
  });
});
