import { describe, expect, it } from "vitest";
import { parseUuid } from "@/shared/utils/uuid";

const ID = "01a28484-70f0-7653-bdef-f77a26224562";

describe("parseUuid", () => {
  it("returns an id unchanged and lowercases an uppercase one", () => {
    expect(parseUuid(ID)).toBe(ID);
    expect(parseUuid(ID.toUpperCase())).toBe(ID);
  });

  it.each([undefined, "", "threads", "not-an-id", `${ID}x`, ` ${ID}`, `${ID}\n`])(
    "rejects %j",
    (segment) => {
      expect(parseUuid(segment)).toBeUndefined();
    },
  );
});
