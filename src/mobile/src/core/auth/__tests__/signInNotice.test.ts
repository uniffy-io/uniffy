import { describe, expect, it, vi } from "vitest";
import { parseStoredNotice } from "@core/auth/signInNotice";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() },
}));

const NOW = new Date("2027-01-01T12:00:00Z");

describe("parseStoredNotice", () => {
  it("returns the message until its moment passes", () => {
    const raw = JSON.stringify({ message: "Scheduled", until: "2027-01-15T12:00:00Z" });
    expect(parseStoredNotice(raw, NOW)).toBe("Scheduled");
    expect(parseStoredNotice(raw, new Date("2027-01-15T12:00:00Z"))).toBeNull();
  });

  it("drops anything it cannot read", () => {
    expect(parseStoredNotice(null, NOW)).toBeNull();
    expect(parseStoredNotice("not json", NOW)).toBeNull();
    expect(parseStoredNotice(JSON.stringify({ message: 1, until: "x" }), NOW)).toBeNull();
    expect(parseStoredNotice(JSON.stringify({ message: "m", until: "never" }), NOW)).toBeNull();
  });
});
