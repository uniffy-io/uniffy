import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SERVER_URL, isHostedServer, normalizeServerUrl } from "@core/config/serverUrl";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));

describe("isHostedServer", () => {
  it("recognizes the hosted service however the address was typed", () => {
    expect(isHostedServer(DEFAULT_SERVER_URL)).toBe(true);
    expect(isHostedServer("cloud.uniffy.io")).toBe(true);
    expect(isHostedServer("https://Cloud.Uniffy.io/api/")).toBe(true);
    expect(isHostedServer("")).toBe(true);
  });

  it("treats every other server as someone else's deployment", () => {
    expect(isHostedServer("https://uniffy.example.com")).toBe(false);
    expect(isHostedServer("http://cloud.uniffy.io")).toBe(false);
    expect(isHostedServer("cloud.uniffy.io.example.com")).toBe(false);
  });
});

describe("normalizeServerUrl", () => {
  it("returns a bare origin", () => {
    expect(normalizeServerUrl("acme.uniffy.io")).toBe("https://acme.uniffy.io");
    expect(normalizeServerUrl("https://acme.uniffy.io/api/")).toBe("https://acme.uniffy.io");
  });
});
