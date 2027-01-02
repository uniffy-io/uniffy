import { describe, expect, it } from "vitest";
import { decodeQrSvg } from "@features/auth/qrSvg";

describe("decodeQrSvg", () => {
  it("adds the view box a scaled drawing needs", () => {
    const svg = decodeQrSvg(
      btoa('<?xml version="1.0"?>\n<svg width="196" height="196"><path/></svg>'),
    );
    expect(svg).toContain('<svg viewBox="0 0 196 196" width="196" height="196">');
  });

  it("keeps a view box that is there", () => {
    const svg = '<svg viewBox="0 0 49 49"><path/></svg>';
    expect(decodeQrSvg(btoa(svg))).toBe(svg);
  });

  it("gives nothing for a broken answer", () => {
    expect(decodeQrSvg("%")).toBeNull();
  });
});
