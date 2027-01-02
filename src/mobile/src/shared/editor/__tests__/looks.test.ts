import { describe, expect, it, vi } from "vitest";
import { createLooks, placeAtHeight, type Near, type Span } from "@shared/editor/looks";
import { showClosed } from "@shared/editor/closedBlocks";
import { splice } from "@shared/mentions/shownText";
import { SAMPLE } from "@shared/mentions/__tests__/sourceSamples";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

type Theme = Parameters<ReturnType<typeof createLooks>["paint"]>[1];
const T = {
  textBright: "bright",
  textDim: "dim",
  accentText: "accent",
  surfaceHover: "fill",
} as Theme;

const START: Near = { index: 0 };
const textOf = (spans: readonly Span[]) => spans.map(({ text }) => text).join("");
const paint = (source: string) => createLooks().paint(showClosed(source), T, START, 0);
const isBold = ({ style }: Span) => style.fontWeight === "700";

/** Each line has bold words, which are in the source as `**b0**` and so on. */
const long = (lines: number) =>
  Array.from({ length: lines }, (_, i) => `line ${i} has **b${i}** in it`).join("\n\n");
const boldIn = (spans: readonly Span[]) =>
  spans.filter(isBold).map(({ text }) => Number(text.slice(1)));

describe("the looks of a text", () => {
  it("is the text letter for letter", () => {
    for (const source of [
      SAMPLE,
      long(300),
      "",
      "\n\n",
      "```ts\na\n\nb\n```",
      "> q\n> - [x] **w**",
    ]) {
      expect(textOf(paint(source))).toBe(showClosed(source).text);
    }
  });

  it("gives words their look and names their color", () => {
    const spans = paint("# Plan\n\nsee **bold** [[[Notes|urn:uniffy:content:NOTE:1]]] now");
    const plain = { color: "bright" };
    expect(spans).toEqual([
      { text: "# ", style: { color: "dim" } },
      { text: "Plan", style: { fontWeight: "700", color: "bright" } },
      { text: "\n\n", style: plain },
      { text: "see ", style: plain },
      { text: "**", style: { color: "dim" } },
      { text: "bold", style: { fontWeight: "700", color: "bright" } },
      { text: "**", style: { color: "dim" } },
      { text: " ", style: plain },
      { text: "@Notes", style: { color: "accent" } },
      { text: " now", style: plain },
    ]);
  });

  it("makes one part of neighbours with the same look", () => {
    expect(paint("one\n\ntwo\n\nthree")).toHaveLength(1);
    expect(paint("```\na\n\nb\n```").map(({ text }) => text)).toEqual(["```", "\na\n\nb\n", "```"]);
    // A line of many looks stands apart, since each key behind it breaks its lines again.
    expect(paint("a **b** c\n\nd\n\ne").map(({ text }) => text)).toEqual([
      "a ",
      "**",
      "b",
      "**",
      " c\n\n",
      "d\n\ne",
    ]);
  });
});

describe("a text with more looks than an input can show", () => {
  const source = long(300);

  it("shows them around the place that is asked for", () => {
    const looks = createLooks();
    const shown = showClosed(source);
    const top = boldIn(looks.paint(shown, T, START, 0));
    expect(top[0]).toBe(0);
    expect(top.length).toBeGreaterThan(10);
    expect(top.length).toBeLessThan(100);
    expect(looks.reach(0)).toBe(true);

    const index = shown.text.indexOf("line 150 ");
    expect(looks.reach(index)).toBe(false);
    const middle = looks.paint(shown, T, { index }, 0);
    expect(looks.reach(index)).toBe(true);
    expect(boldIn(middle)).toContain(150);
    expect(boldIn(middle)).not.toContain(0);
    expect(middle.length).toBeLessThan(260);
    expect(textOf(middle)).toBe(shown.text);
  });

  it("keeps the same lines while somebody writes, also above them", () => {
    const looks = createLooks();
    let shown = showClosed(source);
    const near = { index: shown.text.indexOf("line 150 ") };
    const before = boldIn(looks.paint(shown, T, near, near.index));
    for (const [word, insert] of [
      ["line 150 ", "**new** *and* `more` "],
      ["line 3 ", "from **others**\n\n"],
      ["line 290 ", "from **others**\n\n"],
    ]) {
      const at = shown.text.indexOf(word);
      shown = splice(shown, at, at, insert);
      const spans = looks.paint(shown, T, near, near.index);
      expect(textOf(spans)).toBe(shown.text);
      expect(boldIn(spans).filter((n) => !Number.isNaN(n))).toEqual(before);
    }
  });

  it("follows the cursor, and gives the same parts back when only the cursor moves", () => {
    const looks = createLooks();
    const shown = showClosed(source);
    const top = looks.paint(shown, T, START, 0);
    expect(looks.paint(shown, T, START, 5)).toBe(top);
    const caret = shown.text.indexOf("line 200 ");
    const spans = looks.paint(shown, T, START, caret);
    expect(boldIn(spans)).toContain(200);
    expect(looks.paint(shown, T, START, caret)).toBe(spans);
    expect(boldIn(looks.paint(shown, T, { index: 0 }, caret))).toContain(0);
  });

  it("shows less of a long text that somebody puts in", () => {
    const looks = createLooks();
    const shown = showClosed("one **two**");
    looks.paint(shown, T, START, 0);
    const after = splice(shown, 0, 0, source);
    const spans = looks.paint(after, T, START, 0);
    expect(spans.length).toBeLessThan(260);
    expect(textOf(spans)).toBe(after.text);
  });
});

it("finds the place at a part of the height", () => {
  const shown = showClosed(`${"x".repeat(95)}\n\nshort\n\nlast`);
  expect(placeAtHeight(shown, 0, 10)).toBe(0);
  expect(placeAtHeight(shown, 0.5, 10)).toBe(0);
  expect(placeAtHeight(shown, 0.85, 10)).toBe(shown.text.indexOf("short"));
  expect(placeAtHeight(shown, 1, 10)).toBe(shown.text.length);
  expect(placeAtHeight(shown, -1, 10)).toBe(0);
});
