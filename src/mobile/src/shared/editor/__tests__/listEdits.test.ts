import { describe, expect, it } from "vitest";
import { editor } from "@shared/editor/__tests__/editorInput";
import {
  linesStateAt,
  moveItems,
  pressBackspace,
  pressEnter,
  toggleLines,
} from "@shared/editor/listEdits";
import type { Block } from "@shared/markdown/markdownTree";
import { plainText } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { seeded } from "@shared/mentions/__tests__/sourceSamples";
import { showSource, sourceOf, type ShownEdit } from "@shared/mentions/shownText";

/** "|" stands for the cursor, two of them for a selection. */
function read(marked: string) {
  const start = marked.indexOf("|");
  const end = marked.lastIndexOf("|");
  const source = marked.replaceAll("|", "");
  return { shown: showSource(source), selection: { start, end: end > start ? end - 1 : start } };
}

function write(edit: ShownEdit | null): string | null {
  if (!edit) return null;
  const source = sourceOf(edit.shown);
  const { start, end } = edit.selection;
  if (start === end) return `${source.slice(0, start)}|${source.slice(start)}`;
  return `${source.slice(0, start)}|${source.slice(start, end)}|${source.slice(end)}`;
}

const enter = (marked: string) => {
  const { shown, selection } = read(marked);
  return write(pressEnter(shown, selection.start));
};
const backspace = (marked: string) => {
  const { shown, selection } = read(marked);
  return write(pressBackspace(shown, selection.start));
};
const move = (marked: string, by: 1 | -1) => {
  const { shown, selection } = read(marked);
  return write(moveItems(shown, selection, by));
};
const toggle = (marked: string, style: Parameters<typeof toggleLines>[2]) => {
  const { shown, selection } = read(marked);
  return write(toggleLines(shown, selection, style));
};

describe("Enter", () => {
  it.each([
    ["goes on with a bullet", "- a|", "- a\n- |"],
    ["keeps the sign of the list", "* a|", "* a\n* |"],
    ["cuts an item in two", "- one| two\n- x", "- one\n- |two\n- x"],
    ["adds an item above", "- |a", "- \n- |a"],
    ["goes on with the next number", "1. a|", "1. a\n2. |"],
    ["moves the numbers below on", "1. a|\n2. b\n3. c", "1. a\n2. |\n3. b\n4. c"],
    ["leaves a list that repeats one number", "1. a|\n1. b", "1. a\n1. |\n1. b"],
    ["keeps the bracket of a number", "3) a|\n4) b", "3) a\n4) |\n5) b"],
    ["adds an open box", "- [x] a|", "- [x] a\n- [ ] |"],
    ["stays on its level", "- a\n  - b|\n- c", "- a\n  - b\n  - |\n- c"],
    [
      "numbers each level alone",
      "1. a\n   1. b|\n   2. c\n2. d",
      "1. a\n   1. b\n   2. |\n   3. c\n2. d",
    ],
    ["goes on inside of a quote", "> - a|", "> - a\n> - |"],
    ["goes on from a further line of an item", "- [x] a\n  more|", "- [x] a\n  more\n- [ ] |"],
    ["goes on behind code in an item", "- a\n  ```\n  x\n  ```|", "- a\n  ```\n  x\n  ```\n- |"],
    ["numbers inside of a quote", "> 1. a|\n> 2. b", "> 1. a\n> 2. |\n> 3. b"],
    ["makes room for a longer number", "9. a|\n   - x", "9. a\n10. |\n    - x"],
    [
      "moves what is in an item with its number",
      "1. s\n9. a|\n10. b\n    - x",
      "1. s\n9. a\n10. |\n11. b\n    - x",
    ],
  ])("%s", (_, before, after) => expect(enter(before)).toBe(after));

  it.each([
    ["ends the list", "- a\n- |", "- a\n\n|"],
    ["ends the list with a box", "- [ ] a\n- [ ] |", "- [ ] a\n\n|"],
    ["takes a lonely mark away", "- |", "|"],
    ["cuts a list in two", "1. a\n2. |\n3. b\n4. c", "1. a\n\n|\n\n2. b\n3. c"],
    [
      "leaves no item without the one around it",
      "1. a\n2. |\n   1. x\n   2. y",
      "1. a\n\n|\n\n   2. x\n   3. y",
    ],
    ["goes one level back first", "- a\n  - b\n  - |", "- a\n  - b\n- |"],
    [
      "takes the number of the level around it",
      "1. a\n   - b\n   - |\n2. c",
      "1. a\n   - b\n2. |\n3. c",
    ],
    ["takes the box of the level around it", "- [x] a\n  - b\n  - |", "- [x] a\n  - b\n- [ ] |"],
    ["ends a list in a quote", "> - a\n> - |", "> - a\n> \n> |"],
    ["ends a quote", "> a\n> |", "> a\n\n|"],
    ["ends a quote after its list", "> - a\n> \n> |", "> - a\n\n|"],
  ])("on an empty item %s", (_, before, after) => expect(enter(before)).toBe(after));

  it.each([
    ["words", "a|"],
    ["the space in front of an item", "|- a"],
    ["the mark of an item", "-| a"],
    ["a line of dashes", "- - -|"],
    ["a dash without a space", "-a|"],
    ["code", "```\n- a|\n```"],
    ["code that is not closed yet", "```\n- a|"],
    ["words below an item", "- a\n\nb|"],
  ])("is a line break and no more in %s", (_, before) => expect(enter(before)).toBeNull());

  it("keeps the room in front of code", () => {
    expect(enter("- ```|\n  ```")).toBe("- ```\n  |\n  ```");
    expect(enter("> ```\n> x|")).toBe("> ```\n> x\n> |");
    expect(enter("```\n  x|")).toBe("```\n  x\n  |");
  });
});

it.each([
  ["- a\n-^", "b", "- a\n- b^"],
  ["- [ ]^", "b", "- [ ] b^"],
  ["3. a\n4.^", "b", "3. a\n4. b^"],
  ["-^", "5", "-5^"],
  ["1. a\n1.^", "5", "1. a\n1.5^"],
  ["- a\n-^", "-", "- a\n--^"],
  ["- a\n- ^", "b", "- a\n- b^"],
])("puts a space behind a bare mark in %j before %j", (before, letter, after) => {
  expect(editor(before).type(letter).shown).toBe(after);
});

describe("Backspace at the start of an item", () => {
  it.each([
    ["takes the mark away", "- |a", "|a"],
    ["takes the box along", "- [x] |a", "|a"],
    ["makes a paragraph of its own", "- a\n- |b\n- c", "- a\n\n|b\n- c"],
    ["goes on with the numbers", "1. a\n2. |b\n3. c", "1. a\n\n|b\n\n2. c"],
    ["leaves a level", "- a\n  - |b", "- a\n\n|b"],
    ["stays in the quote", "> - |a", "> |a"],
    ["takes the quote away", "> |a", "|a"],
  ])("%s", (_, before, after) => expect(backspace(before)).toBe(after));

  it.each(["- a|", "-| a", "|- a", "a|", "```\n- |a\n```"])(
    "does nothing of its own in %j",
    (text) => expect(backspace(text)).toBeNull(),
  );
});

describe("a level in and out", () => {
  it.each([
    ["a bullet", "- a\n- b|", "- a\n  - b|"],
    ["a number", "1. a\n2. b|\n3. c", "1. a\n   1. b|\n2. c"],
    ["to what is there", "1. a\n   1. x\n2. b|", "1. a\n   1. x\n   2. b|"],
    ["with its children", "- a\n- b|\n  - c\n- d", "- a\n  - b|\n    - c\n- d"],
    ["with the lines in it", "- a\n- b|\n  more\n\n  end", "- a\n  - b|\n    more\n\n    end"],
    ["two items", "- a\n- |b\n- c|\n- d", "- a\n  - |b\n  - c|\n- d"],
    ["in a quote", "> - a\n> - b|", "> - a\n>   - b|"],
    ["with the steps of the list", "- a\n    - x\n- b|", "- a\n    - x\n    - b|"],
  ])("moves %s in", (_, before, after) => expect(move(before, 1)).toBe(after));

  it.each([
    ["a bullet", "- a\n  - b|", "- a\n- b|"],
    ["a number", "1. a\n   1. b|\n   2. c\n2. d", "1. a\n2. b|\n   1. c\n3. d"],
    ["a bullet into numbers", "1. a\n   - b|\n2. c", "1. a\n2. b|\n3. c"],
    ["with its children", "- a\n  - b|\n    - c", "- a\n- b|\n  - c"],
  ])("moves %s out", (_, before, after) => expect(move(before, -1)).toBe(after));

  it("has no place for a first item, a top level and plain words", () => {
    expect(move("- a|\n- b", 1)).toBeNull();
    expect(move("- a\n  - b|", 1)).toBeNull();
    expect(move("- a|", -1)).toBeNull();
    expect(move("a|", 1)).toBeNull();
    const { shown, selection } = read("- a\n- b|");
    expect(linesStateAt(shown, selection)).toMatchObject({ canGoIn: true, canGoOut: false });
  });
});

describe("line buttons", () => {
  it.each([
    ["a bullet on", "a|", "bullet", "- a|"],
    ["a bullet off", "- a|", "bullet", "a|"],
    ["a number instead of a bullet", "- a|", "number", "1. a|"],
    ["the next number", "1. a\nb|\n2. c", "number", "1. a\n2. b|\n3. c"],
    ["numbers on all lines", "|a\nb\nc|", "number", "1. |a\n2. b\n3. c|"],
    ["bullets off all lines", "- |a\n- b|", "bullet", "|a\n\nb|"],
    ["a box", "- a|", "box", "- [ ] a|"],
    ["a heading", "a|", "h2", "## a|"],
    ["another heading", "# a|", "h2", "## a|"],
    ["a heading off", "## a|", "h2", "a|"],
    ["a quote around an item", "- a|", "quote", "> - a|"],
    ["a quote off", "> - a|", "quote", "- a|"],
    ["nested bullets to boxes", "- a\n  - b|", "box", "- a\n  - [ ] b|"],
  ] as const)("puts %s", (_, before, style, after) => expect(toggle(before, style)).toBe(after));

  it("knows what the lines are", () => {
    const at = (marked: string) => {
      const { shown, selection } = read(marked);
      return linesStateAt(shown, selection).styles;
    };
    expect(at("> - [x] a|")).toEqual(["quote", "done"]);
    expect(at("- |a\n- [ ] b|")).toEqual([]);
    expect(at("### a|")).toEqual(["h3"]);
  });
});

it("counts a mention as its name", () => {
  const shown = showSource("- [[[1. Plan|urn:uniffy:content:NOTE:ID-1]]]\n- b");
  const edit = pressEnter(shown, "- @1. Plan".length);
  expect(edit && sourceOf(edit.shown)).toBe(
    "- [[[1. Plan|urn:uniffy:content:NOTE:ID-1]]]\n- \n- b",
  );
});

type Item = { name: string; depth: number };

function itemsOf(blocks: readonly Block[], depth = 0): Item[] {
  return blocks.flatMap((block): Item[] => {
    if (block.type === "quote") return itemsOf(block.children, depth);
    if (block.type !== "list") return [];
    return block.items.flatMap(({ children: [first, ...rest] }) => [
      { name: first?.type === "paragraph" ? plainText(first.children) : "", depth },
      ...itemsOf(rest, depth + 1),
    ]);
  });
}

it("moves, adds and numbers items as the reader of Markdown sees them", () => {
  for (let seed = 1; seed <= 400; seed += 1) {
    const rand = seeded(seed * 7919);
    const quote = rand(4) ? "" : "> ";
    const lines: string[] = [];
    const places: { column: number; content: number; next: number }[] = [];
    for (let i = 0; i < 3 + rand(12); i += 1) {
      const depth = Math.min(places.length, rand(4));
      places.length = Math.min(places.length, depth + 1);
      const column = places[depth]?.column ?? places[depth - 1]?.content ?? 0;
      const isNumber = places[depth] ? places[depth].next > 0 : rand(2) === 1;
      const number = places[depth]?.next || (isNumber ? 1 + (i === 0 ? rand(10) : 0) : 0);
      const sign = isNumber ? `${number}. ` : "- ";
      places[depth] = { column, content: column + sign.length, next: isNumber ? number + 1 : 0 };
      lines.push(`${quote}${" ".repeat(column)}${sign}w${i}`);
    }
    const source = lines.join("\n");
    const before = itemsOf(parseMarkdown(source, "space"));
    expect(before, `seed ${seed}`).toHaveLength(lines.length);
    const at = rand(lines.length);
    const end = lines.slice(0, at + 1).join("\n").length;
    const caret = { start: end, end };
    const roll = rand(3);
    const edit =
      roll === 0
        ? pressEnter(showSource(source), end)
        : moveItems(showSource(source), caret, roll === 1 ? 1 : -1);
    if (!edit) continue;
    const { start } = edit.selection;
    const text =
      roll === 0
        ? `${edit.shown.text.slice(0, start)}new${edit.shown.text.slice(start)}`
        : edit.shown.text;
    const after = itemsOf(parseMarkdown(text, "space"));
    const expected = before.map((item) => ({ ...item }));
    if (roll === 0) expected.splice(at + 1, 0, { name: "new", depth: before[at].depth });
    else {
      let last = at;
      while (before[last + 1]?.depth > before[at].depth) last += 1;
      for (let i = at; i <= last; i += 1) expected[i].depth += roll === 1 ? 1 : -1;
    }
    expect(after, `seed ${seed}\n${source}\n->\n${text}`).toEqual(expected);
  }
});
