import { describe, expect, it } from "vitest";
import { isPlain } from "@shared/markdown/isPlain";

describe("isPlain", () => {
  it.each([
    "A sentence, with (words) and 5% more: it's fine!",
    "Two lines\nof one paragraph.",
    "Изречение с думи \u2013 \u201eтака\u201c.",
    "a-b = c + d",
  ])("takes %j", (part) => expect(isPlain(part)).toBe(true));

  it.each([
    "",
    " indented",
    "1. item",
    "- item",
    "word\n- item",
    "word\n---",
    "word\n===",
    "# title",
    "*bold*",
    "snake_case",
    "a `code`",
    "a [link](b)",
    "price $5",
    "a@b.de",
    "https://a.de",
    "see www.a.de",
    "see WWW.a.de",
    "a | b",
    "a &amp; b",
    "a <b>",
    "back\\slash",
    "a ~b~",
    "two  \nlines",
    "word\n\nword",
    "a\tb",
    "\uE0000\uE001",
  ])("leaves %j to the parser", (part) => expect(isPlain(part)).toBe(false));
});
