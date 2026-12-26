import { describe, expect, it } from "vitest";
import { isHostedService } from "@/shared/utils/hostedService";

describe("isHostedService", () => {
  it("is true for the service Uniffy runs, in any case", () => {
    expect(isHostedService("cloud.uniffy.io")).toBe(true);
    expect(isHostedService("Cloud.Uniffy.IO")).toBe(true);
  });

  it("is false for a self-hosted server, including look-alike names", () => {
    expect(isHostedService("uniffy.example.com")).toBe(false);
    expect(isHostedService("cloud.uniffy.io.example.com")).toBe(false);
    expect(isHostedService("localhost")).toBe(false);
  });
});
