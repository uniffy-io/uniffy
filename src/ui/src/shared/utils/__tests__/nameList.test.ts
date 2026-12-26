import { describe, expect, it } from "vitest";
import { joinNames } from "@/shared/utils/nameList";

describe("joinNames", () => {
  it("reads as one phrase and names a repeated organization once", () => {
    expect(joinNames(["Acme"])).toBe("Acme");
    expect(joinNames(["Acme", "Globex"])).toBe("Acme and Globex");
    expect(joinNames(["Acme", "Globex", "Acme", "Initech"])).toBe("Acme, Globex, and Initech");
  });
});
