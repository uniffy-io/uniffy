import { describe, expect, it } from "vitest";
import { boxesIn, tickIn } from "@shared/markdown/boxes";
import type { Block } from "@shared/markdown/markdownTree";
import { boxPlaces, parseMarkdown } from "@shared/markdown/parseMarkdown";
import { seeded } from "@shared/mentions/__tests__/sourceSamples";

const BOB = "[[[Bob [x] Smith|urn:uniffy:content:USER:ID-3]]]";

/** What each box shows, in the order a reader sees them. */
function checksOf(blocks: readonly Block[]): boolean[] {
  return blocks.flatMap((block): boolean[] => {
    if (block.type === "quote") return checksOf(block.children);
    if (block.type === "footnotes") return block.notes.flatMap((note) => checksOf(note.children));
    if (block.type !== "list") return [];
    return block.items.flatMap(({ checked, children }) => [
      ...(checked === null ? [] : [checked]),
      ...checksOf(children),
    ]);
  });
}

const read = (source: string) => checksOf(parseMarkdown(source, "space"));

function tick(drawn: string, index: number, source = drawn): string | null {
  const found = tickIn({ source: drawn, index, checked: read(drawn)[index] }, source);
  return found && source.slice(0, found.index) + found.insert + source.slice(found.index + 1);
}

describe("the place of a box", () => {
  it.each([
    ["in a plain list", "- [ ] a\n- [x] b", 2],
    ["on three levels", "- [ ] a\n  - [x] b\n    1. [ ] c\n- d", 3],
    ["in a quote", "> - [ ] a\n> - [X] b", 2],
    ["behind a mention", `${BOB} and $x^2$\n\n- [ ] ${BOB} a\n- [x] b`, 2],
    ["in a footnote", "- [ ] a[^1]\n\n[^1]: - [x] n\n\n- [ ] b", 3],
    ["not in code", "```\n- [ ] a\n```\n\n- [x] b", 1],
    ["not without words", "- [ ]\n- [ ] b", 1],
    ["below front matter", "---\na: [ ]\n---\n\n- [ ] b", 1],
    ["with two letters per line break", "a\r\n\r\n- [ ] b\r\n- [x] c", 2],
  ])("is found %s", (_, source, count) => {
    const checks = read(source);
    expect(checks).toHaveLength(count);
    const letters = boxPlaces(source).map((place) => source.slice(place - 1, place + 2));
    expect(letters.map((letter) => /\[x\]/i.test(letter))).toEqual(checks);
    expect(letters.every((letter) => /^\[[ x]\]$/i.test(letter))).toBe(true);
    const blocks = parseMarkdown(source, "space");
    expect(blocks.reduce((sum, block) => sum + boxesIn(block), 0)).toBe(count);
  });

  it("ticks the one box that was tapped in any text", () => {
    const parts = ["- [ ] a", "  - [x] b", "- c", "> - [ ] a", BOB, "", "1. [ ] d", "- [ ] a", "x"];
    for (let seed = 1; seed <= 60; seed += 1) {
      const rand = seeded(seed * 7919);
      const source = Array.from({ length: 10 }, () => parts[rand(parts.length)]).join("\n");
      const before = read(source);
      before.forEach((checked, index) => {
        const ticked = tick(source, index);
        const expected = before.map((each, i) => (i === index ? !checked : each));
        expect(ticked && read(ticked), `seed ${seed}\n${source}`).toEqual(expected);
      });
    }
  });
});

describe("a tap on a box that others moved meanwhile", () => {
  const LIST = "- [ ] abc\n- [ ] abd\n- [x] milk";

  it.each([
    ["an item above it", `- [ ] new\n${LIST}`, 1, `- [ ] new\n- [ ] abc\n- [x] abd\n- [x] milk`],
    ["words above it", `Hello\n\n${LIST}`, 0, `Hello\n\n- [x] abc\n- [ ] abd\n- [x] milk`],
    ["other words in it", LIST.replace("abd", "abd e"), 1, "- [ ] abc\n- [x] abd e\n- [x] milk"],
    ["the first one gone", "- [ ] abd\n- [x] milk", 1, "- [x] abd\n- [x] milk"],
    ["a tick on another one", LIST.replace("[ ]", "[x]"), 1, "- [x] abc\n- [x] abd\n- [x] milk"],
  ])("finds it with %s", (_, now, index, after) => expect(tick(LIST, index, now)).toBe(after));

  it.each([
    ["it is gone", "- [ ] abd\n- [x] milk", 0],
    ["the list is another one", "- [ ] one\n- [ ] two\n- [ ] three", 0],
    ["there is no box left", "abc", 0],
  ])("leaves all others alone when %s", (_, now, index) =>
    expect(tick(LIST, index, now)).toBeNull(),
  );

  it("does not guess between two boxes with the same words", () => {
    const same = "- [ ] milk\n- [ ] milk";
    expect(tick(same, 1, `- [ ] milk\n${same}`)).toBeNull();
    expect(tick(same, 1, `Words\n\n${same}`)).toBe("Words\n\n- [ ] milk\n- [x] milk");
  });

  it("does nothing when somebody else ticked it already", () => {
    expect(tick(LIST, 0, LIST.replace("[ ]", "[x]"))).toBeNull();
  });
});
