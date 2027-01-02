import { describe, expect, it } from "vitest";
import { stripMarkdown } from "@/features/search/utils/stripMarkdown";

describe("stripMarkdown", () => {
  it.each([
    "[[[Anna|urn:uniffy:content:USER:a1]]]",
    "[[[Anna\\|urn:uniffy:content:USER:a1]]]",
    "\\[\\[\\[Anna|urn:uniffy:content:USER:a1]]]",
    "\\[\\[\\[Anna|urn:uniffy:content:USER:a1\\]\\]\\]",
    "\\[\\[\\[Anna\\|urn:uniffy:content:USER:a1\\]\\]\\]",
  ])("keeps only the label of %s", (mention) => {
    expect(stripMarkdown(`| ${mention} | Done |`)).toBe("Anna Done");
  });
});
