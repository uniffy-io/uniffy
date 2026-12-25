import { describe, expect, it } from "vitest";
import { joinNames } from "@shared/lib/joinNames";

describe("joinNames", () => {
  it("reads as a list in a sentence", () => {
    expect(joinNames([])).toBe("");
    expect(joinNames(["Acme"])).toBe("Acme");
    expect(joinNames(["Acme", "Globex"])).toBe("Acme and Globex");
    expect(joinNames(["Acme", "Globex", "Initech"])).toBe("Acme, Globex and Initech");
  });
});
