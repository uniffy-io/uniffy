import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SERVER_URL,
  isHostedServer,
  isServerAddress,
  normalizeServerUrl,
} from "@core/config/serverUrl";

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
  it.each([
    ["acme.uniffy.io", "https://acme.uniffy.io"],
    ["  https://acme.uniffy.io \n", "https://acme.uniffy.io"],
    ["https://acme.uniffy.io/api/", "https://acme.uniffy.io"],
    ["https://acme.uniffy.io/notes/12?tab=1#top", "https://acme.uniffy.io"],
    ["acme.uniffy.io/login", "https://acme.uniffy.io"],
    ["HTTPS://Acme.Uniffy.io", "https://acme.uniffy.io"],
    ["192.168.1.5:8080", "https://192.168.1.5:8080"],
    ["http://localhost:3000/", "http://localhost:3000"],
    ["http://[fe80::1]:3000/api", "http://[fe80::1]:3000"],
  ])("returns the origin of %j", (typed, origin) => {
    expect(isServerAddress(typed)).toBe(true);
    expect(normalizeServerUrl(typed)).toBe(origin);
  });
});

describe("isServerAddress", () => {
  it("takes an empty field for the hosted service", () => {
    expect(isServerAddress(" ")).toBe(true);
    expect(normalizeServerUrl(" ")).toBe(DEFAULT_SERVER_URL);
  });

  it.each(["my server", "https://", "ftp://acme.uniffy.io", "https:/acme", "acme:port", "a@b.io"])(
    "refuses %j",
    (typed) => expect(isServerAddress(typed)).toBe(false),
  );
});
