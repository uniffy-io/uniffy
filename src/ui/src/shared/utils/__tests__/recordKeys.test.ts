import { describe, expect, it } from "vitest";
import { isSafeRecordKey } from "@/shared/utils/recordKeys";

describe("isSafeRecordKey", () => {
  it.each(["__proto__", "constructor", "prototype"])("refuses %s", (key) => {
    expect(isSafeRecordKey(key)).toBe(false);
  });

  it.each(["01a28484-70f0-7653-bdef-f77a26224562", "F", "proto"])("accepts %s", (key) => {
    expect(isSafeRecordKey(key)).toBe(true);
  });
});
