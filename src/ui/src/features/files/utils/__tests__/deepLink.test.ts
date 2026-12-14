import { describe, expect, it } from "vitest";
import { deepLinkStep } from "@/features/files/utils/deepLink";
import type { SerializedFile } from "@/features/files/store/filesThunks";

const linked = { id: "linked", filename: "linked.pdf" } as SerializedFile;

describe("deepLinkStep", () => {
  it("fetches only the linked row when no loaded page holds it", () => {
    expect(deepLinkStep("linked", null, true, [])).toEqual({ action: "fetch" });
    expect(deepLinkStep("linked", null, false, ["a", "b"])).toEqual({ action: "fetch" });
  });

  it("waits for the first page once the row is known", () => {
    expect(deepLinkStep("linked", linked, true, [])).toEqual({ action: "wait" });
  });

  it("walks the loaded list around a file it holds", () => {
    expect(deepLinkStep("linked", linked, false, ["a", "linked", "b"])).toEqual({
      action: "open",
      file: linked,
      playlist: ["a", "linked", "b"],
    });
  });

  it("opens a file outside the loaded list on its own", () => {
    expect(deepLinkStep("linked", linked, false, ["a", "b"])).toEqual({
      action: "open",
      file: linked,
      playlist: ["linked"],
    });
  });
});
