import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockAt,
  deleteBlock,
  isClosed,
  moveBlock,
  replaceBlock,
  showNewer,
  showClosed,
} from "@shared/editor/closedBlocks";
import { editor } from "@shared/editor/__tests__/editorInput";
import { EDITOR_RULES } from "@shared/editor/editorRules";
import type { Block } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { createShownField } from "@shared/mentions/shownField";
import { randomSource, SAMPLE, seeded } from "@shared/mentions/__tests__/sourceSamples";
import { sourceOf, type ShownText } from "@shared/mentions/shownText";

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";
const TABLE_NAME = "Table, 2 columns, 1 row";
const CODE = "```ts\nlet a;\n```";
const PICTURE = '![sea](/api/files/ORG/ID "At the sea")<!--uniffy:image-ratio=0.5-->';
const FORMULA = "$$\nE = mc^2\n$$";

const names = (source: string) =>
  showClosed(source)
    .pieces.filter(isClosed)
    .map(({ start, end }) => showClosed(source).text.slice(start, end));

describe("what stands closed in the editor", () => {
  it.each([
    ["a table", TABLE, [TABLE_NAME]],
    [
      "a table with a mention in it",
      "| [[[Bob|urn:uniffy:content:USER:1]]] |\n| --- |",
      ["Table, 1 column, 0 rows"],
    ],
    ["a table in a quote", "> | a |\n> | - |\n> | 1 |\n> end", ["Table, 1 column, 2 rows"]],
    ["a table in an item", "- x\n- | a |\n  | - |\n  | 1 |\n- y", ["Table, 1 column, 1 row"]],
    ["a picture", PICTURE, ["Picture: At the sea"]],
    ["a picture without a name", "![1.00](/x)", ["Picture"]],
    ["a formula", FORMULA, ["Formula: E = mc^2"]],
    ["a formula on one line", "$$a+b$$", ["Formula: a+b"]],
    ["a formula in a fence", "```latex\na+b\n```", ["Formula: a+b"]],
    ["the marks of code", CODE, ["```ts", "```"]],
    ["a video", "[[[video|/v/1|clip.mp4]]]", ["clip.mp4"]],
    ["the contents", "[[[toc]]]", ["Table of contents"]],
  ])("is %s", (_, source, expected) => expect(names(source)).toEqual(expected));

  it.each([
    ["rows without a line below the head", "| a | b |\n| 1 | 2 |"],
    ["a head with other columns", "| a |\n| - | - |"],
    ["a table in code", "```\n| a |\n| - |"],
    ["code that never ends", "```ts\nlet a;"],
    ["a formula in a sentence", "so $a+b$ is"],
    ["a picture in code", "`![a](/x)`"],
  ])("is not %s", (_, source) => expect(names(source)).toEqual([]));

  it("gives back every letter", () => {
    expect(sourceOf(showClosed(SAMPLE))).toBe(SAMPLE);
    for (let seed = 1; seed <= 500; seed += 1) {
      const rand = seeded(seed * 104729);
      const parts = [
        TABLE,
        CODE,
        PICTURE,
        FORMULA,
        "\n",
        "\n\n",
        "x",
        "- ",
        "> ",
        "  ",
        "| a |",
        "| - |",
      ];
      const source =
        Array.from({ length: 12 }, () => parts[rand(parts.length)]).join("") +
        randomSource(rand, 8);
      expect(sourceOf(showClosed(source)), `seed ${seed}`).toBe(source);
    }
  });

  it("closes only tables that a reader sees, and nearly all of them", () => {
    let missed = 0;
    let seen = 0;
    const tablesOf = (blocks: readonly Block[]): string[] =>
      blocks.flatMap((block) => {
        if (block.type === "table") return [`${block.alignments.length}x${block.rows.length - 1}`];
        if (block.type === "quote") return tablesOf(block.children);
        return block.type === "list" ? block.items.flatMap((item) => tablesOf(item.children)) : [];
      });
    const parts = [
      "| a | b |",
      "| - | - |",
      "| 1 | 2 |",
      "",
      "x",
      "- x",
      "# x",
      "> x",
      "```",
      "1. x",
    ];
    for (let seed = 1; seed <= 1500; seed += 1) {
      const rand = seeded(seed * 7919);
      const mark = ["", "> "][rand(2)];
      const source = Array.from({ length: 9 }, () => mark + parts[rand(rand(2) ? 5 : 10)]).join(
        "\n",
      );
      const found = showClosed(source)
        .pieces.filter(({ kind }) => kind === "table")
        .map(({ start, end }) =>
          showClosed(source).text.slice(start, end).match(/\d+/g)?.join("x"),
        );
      const read = tablesOf(parseMarkdown(source, "space"));
      let at = 0;
      for (const table of found) {
        at = read.indexOf(table ?? "", at) + 1;
        expect(at, `seed ${seed}\n${source}`).toBeGreaterThan(0);
      }
      seen += read.length;
      missed += read.length - found.length;
    }
    expect(seen).toBeGreaterThan(200);
    expect(missed / seen).toBeLessThan(0.05);
  });
});

describe("a key at a closed block", () => {
  it("takes it out as a whole from its end", () => {
    const at = editor(`One.\n\n${TABLE}^\n\nTwo.`).backspace();
    expect(at.source).toBe("One.\n\n\n\nTwo.");
    expect(at.shown).toBe("One.\n\n^\n\nTwo.");
    expect(editor(`x ${PICTURE}^ y`).backspace().source).toBe("x  y");
    expect(editor("$$a+b$$^").backspace().source).toBe("");
  });

  it("takes both marks of code out and leaves the code", () => {
    expect(editor(`${CODE}^`).backspace().source).toBe("\nlet a;\n");
    expect(editor(CODE).moveTo("```ts", 5).backspace().source).toBe("\nlet a;\n");
    const both = editor(`x\n${CODE}\ny`).select(0, "x\n```ts\nlet".length).type("");
    expect(both.source).toBe(" a;\n\ny");
  });

  it("takes out what a selection cuts", () => {
    const at = editor(`One.\n\n${TABLE}\n\nTwo.`).select("One.\n\nTab".length, 100);
    const end = at.field.current().text.length;
    expect(at.select("One.\n\nTab".length, end).type("").source).toBe("One.\n\n");
  });

  it("puts words on a line of their own", () => {
    expect(editor(`${TABLE}^`).type("x").source).toBe(`${TABLE}\n\nx`);
    expect(editor(`${TABLE}\n^`).type("x").source).toBe(`${TABLE}\n\nx`);
    expect(editor(`^${TABLE}`).type("x").source).toBe(`x\n${TABLE}`);
    expect(editor(`${CODE}^`).type("x").source).toBe(`${CODE}\nx`);
    expect(editor(CODE).moveTo("```ts", 5).type("x").shown).toBe("```ts\nx^\nlet a;\n```");
    expect(editor(`> ${TABLE.replaceAll("\n", "\n> ")}^`).type("x").shown).toBe(
      `> ${TABLE_NAME}\n>\n> x^`,
    );
  });

  it("leaves words beside a picture where they are", () => {
    expect(editor(`${PICTURE}^`).type("x").source).toBe(`${PICTURE}x`);
  });

  it("keeps the line break that a block needs, and the cursor goes to its end", () => {
    const at = editor(`${TABLE}\n\n^Two.`).backspace();
    expect(at.source).toBe(`${TABLE}\n\nTwo.`);
    expect(at.shown).toBe(`${TABLE_NAME}\n^\nTwo.`);
    at.backspace();
    expect(at.shown).toBe(`${TABLE_NAME}^\n\nTwo.`);
    expect(at.backspace().source).toBe("\n\nTwo.");
    expect(editor(`${TABLE}\n\n^`).backspace().source).toBe(TABLE);
  });

  it("puts letters that land inside of a name behind it", () => {
    const at = editor(`${TABLE}\n\nx`).moveTo("able").type("o");
    expect(at.source).toBe(`${TABLE}\n\no\n\nx`);
    expect(at.type("k").source).toBe(`${TABLE}\n\nok\n\nx`);
  });

  it("does not let a keyboard correct a word of a name", () => {
    const at = editor(TABLE).select("Table, 2 ".length, "Table, 2 columns".length).type("column");
    expect(at.source).toBe(TABLE);
    expect(editor(`${TABLE}^`).type(" ").source).toBe(TABLE);
    const emoji = editor(`${TABLE}^`).type("\u{1F600}");
    expect(emoji.source).toBe(`${TABLE}\n\n\u{1F600}`);
  });

  it("brings the whole block back when the keyboard undoes its loss", () => {
    const at = editor(`One.\n\n${TABLE}^`).backspace();
    expect(at.source).toBe("One.\n\n");
    const torn = `One.\n\n${TABLE_NAME.slice(0, -1)}`;
    expect(at.report(torn).source).toBe(`One.\n\n${TABLE}`);
    const again = editor(`One.\n\n${TABLE}^`).backspace();
    expect(again.report(`One.\n\n${TABLE_NAME}`).source).toBe(`One.\n\n${TABLE}`);
  });

  it("follows a key that was pressed before the answer was shown", () => {
    const list = editor("- a^").type("\n");
    expect(list.source).toBe("- a\n- ");
    expect(list.report("- a\nb").source).toBe("- a\n- b");
    expect(list.report("- a\nbc").shown).toBe("- a\n- bc^");
    expect(list.report("- a\n- bcd").source).toBe("- a\n- bcd");
    const removed = editor(`x\n${TABLE}^`).backspace();
    expect(removed.report(`x\n${TABLE_NAME.slice(0, -2)}`).source).toBe("x\n");
    const undone = editor("- a^").type("\n");
    expect(undone.report("- a").source).toBe("- a");
  });
});

it("follows a fast hand for as long as the input does not show the answer", () => {
  vi.useFakeTimers();
  const at = editor("- a^\n- z").type("\n");
  let native = "- a\n\n- z";
  for (const letter of "a longer sentence") {
    vi.advanceTimersByTime(150);
    const end = native.indexOf("\n- z");
    native = native.slice(0, end) + letter + native.slice(end);
    at.report(native);
  }
  expect(at.source).toBe("- a\n- a longer sentence\n- z");
  vi.useRealTimers();
});

it("keeps the mark when the input repeats a text from before it showed the mark", () => {
  const at = editor("- a^").type("\n").report("- a\nb", 5).report("- a\nb", 5);
  expect(at.shown).toBe("- a\n- b^");
  expect(at.report("- a\nbc", 6).shown).toBe("- a\n- bc^");
  expect(at.report("- a\n- bcd", 9).source).toBe("- a\n- bcd");
});

it("answers a second Enter that came before the input showed the first one", () => {
  const twice = editor("- [x] a^\n- [ ] z").type("\n");
  expect(twice.report("- [x] a\n\n\n- [ ] z", 9).source).toBe(
    editor("- [x] a^\n- [ ] z").type("\n").type("\n").source,
  );
  const next = editor("1. a^\n2. z").type("\n").report("1. a\nb\n2. z", 6);
  next.report("1. a\nb\n\n2. z", 7);
  expect(next.shown).toBe("1. a\n2. b\n3. ^\n4. z");
  expect(next.report("1. a\nb\nc\n2. z").shown).toBe("1. a\n2. b\n3. c^\n4. z");
});

it("keeps the mark when letters behind it are corrected before the input shows it", () => {
  const at = editor("- a^").type("\n").report("- a\nteh");
  expect(at.report("- a\nthe ").source).toBe("- a\n- the ");
  expect(at.report("- a\nth").source).toBe("- a\n- th");
});

it("keeps the bullet when a busy app hears late that the input repeats the text from before it", () => {
  vi.useFakeTimers();
  const at = editor("- a^").type("\n").report("- a\nb", 5);
  const pressedAt = Date.now();
  vi.advanceTimersByTime(800);
  expect(at.report("- a\nb", 5, pressedAt).shown).toBe("- a\n- b^");
  vi.useRealTimers();
});

it("keeps the bullet when the keyboard takes a word out and puts another one in", () => {
  const at = editor("- a^").type("\n").report("- a\ntr", 6).report("- a\n", 4);
  expect(at.report("- a\nTr ", 7).shown).toBe("- a\n- Tr ^");
});

describe("undo of a keyboard", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const wait = () => vi.advanceTimersByTime(2_000);

  it("brings back a block when the platform writes at places from before", () => {
    const source = `> A quote with a list\n>\n> - one\n\n${TABLE}`;
    const at = editor(`${source}^`).backspace();
    expect(at.source).toBe("> A quote with a list\n>\n> - one\n\n");
    wait();
    at.report("> A quo one\n\n\n");
    expect(at.source).toBe(source);
    expect(at.shown.endsWith("row^")).toBe(true);
  });

  it("goes back step by step, and never tears a word", () => {
    const at = editor("- one\n- two^");
    wait();
    at.type("\n");
    wait();
    at.type("x");
    wait();
    expect(at.source).toBe("- one\n- two\n- x");
    at.report("- oe\n- two\n- x");
    expect(at.source).toBe("- one\n- two\n- ");
    wait();
    at.report("- oe\n- two\n- ");
    expect(at.shown).toBe("- one\n- two^");
    wait();
    at.report("- oe\n- two");
    expect(at.shown).toBe("- one\n- two^");
  });

  it("takes back a button as well, and keeps what others wrote", () => {
    const field = createShownField("one\ntwo", EDITOR_RULES);
    field.edit(showClosed("one\n**two**"), { start: 7, end: 7 });
    wait();
    field.type("ne\n**two**", { start: 11, end: 11 });
    expect(sourceOf(field.current())).toBe("one\ntwo");
    field.edit(showClosed("one\n**two**"), { start: 7, end: 7 });
    field.merge(showClosed("zero\none\n**two**"));
    wait();
    field.type("zer\none\n**two**", { start: 16, end: 16 });
    expect(sourceOf(field.current())).toBe("zero\none\n**two**");
  });

  it("takes Enter when the platform tells its new cursor first", () => {
    const field = createShownField("- a\n- b", EDITOR_RULES);
    wait();
    field.type("- a\n\n- b", { start: 4, end: 4 }, 4);
    expect(field.current().text).toBe("- a\n- \n- b");
  });

  it("does not take a correction in the line of the cursor for it", () => {
    const at = editor("one\nI recieve^");
    wait();
    at.report("one\nI receive");
    expect(at.source).toBe("one\nI receive");
  });
});

describe("a list and the keyboard", () => {
  it.each([
    ["Enter", "- a^", "\n", "- a\n- ^"],
    ["Enter with a corrected word", "- teh^", null, "- the\n- ^"],
    ["pasted lines", "- a^", "b\nc\nd", "- ab\nc\nd^"],
    ["an emoji", "- a\n- ^", "\u{1F44D}", "- a\n- \u{1F44D}^"],
  ])("answers %s", (_, before, insert, after) => {
    const at = editor(before);
    if (insert === null) at.select("- ".length, "- teh".length).type("the\n");
    else at.type(insert);
    expect(at.shown).toBe(after);
  });

  it("knows from the cursor which of two line breaks is the new one", () => {
    const at = editor("- a^\n\n- b").type("\n");
    expect(at.shown).toBe("- a\n- ^\n\n- b");
    expect(editor("- a\n^\n- b").type("\n").shown).toBe("- a\n\n^\n- b");
  });
});

describe("a text that others changed", () => {
  it("leaves a table open while somebody writes it", () => {
    const typed: ShownText = { text: TABLE, pieces: [] };
    expect(showNewer(`x\n\n${TABLE}`, typed, TABLE.length, TABLE.length + 3).pieces).toEqual([]);
    expect(showNewer(`x\n\n${TABLE}`, typed, 0, 0).pieces).toHaveLength(1);
  });

  it("keeps a closed table closed with the cursor right behind it", () => {
    const current = showClosed(TABLE);
    const end = current.text.length;
    expect(showNewer(`x\n\n${TABLE}`, current, end, TABLE.length + 3).pieces).toHaveLength(1);
  });
});

describe("the sheet of a block", () => {
  const pick = (source: string, kind: string) => {
    const shown = showClosed(source);
    const block = shown.pieces.find((piece) => piece.kind === kind);
    if (!block) throw new Error(`no ${kind}`);
    return { shown, block };
  };

  it("finds the block under a tap and none beside it", () => {
    const shown = showClosed(`x\n${TABLE}`);
    expect(blockAt(shown, 5)?.kind).toBe("table");
    expect(blockAt(shown, 2)).toBeNull();
    expect(blockAt(shown, shown.text.length)).toBeNull();
  });

  it("moves it by a paragraph", () => {
    const source = `One\nmore.\n\n${TABLE}\n\n${CODE}\n\nEnd.`;
    const table = pick(source, "table");
    const up = moveBlock(table.shown, table.block, -1);
    expect(up && sourceOf(up.shown)).toBe(`${TABLE}\n\nOne\nmore.\n\n${CODE}\n\nEnd.`);
    const down = moveBlock(table.shown, table.block, 1);
    expect(down && sourceOf(down.shown)).toBe(`One\nmore.\n\n${CODE}\n\n${TABLE}\n\nEnd.`);
    const code = pick(source, "fenceEnd");
    const last = moveBlock(code.shown, code.block, 1);
    expect(last && sourceOf(last.shown)).toBe(`One\nmore.\n\n${TABLE}\n\nEnd.\n\n${CODE}`);
    const first = pick(TABLE, "table");
    expect(moveBlock(first.shown, first.block, -1)).toBeNull();
  });

  it("knows that nothing stands above it but empty lines", () => {
    for (const lines of ["\n", "\n\n", "  \n\n"]) {
      const table = pick(`${lines}${TABLE}\n\nEnd.`, "table");
      expect(moveBlock(table.shown, table.block, -1)).toBeNull();
      expect(moveBlock(table.shown, table.block, 1)).not.toBeNull();
    }
  });

  it("deletes it with its line, and code with both marks", () => {
    const table = pick(`One.\n\n${TABLE}\n\nEnd.`, "table");
    expect(sourceOf(deleteBlock(table.shown, table.block).shown)).toBe("One.\n\n\nEnd.");
    const code = pick(`${CODE}\nx`, "fence");
    expect(sourceOf(deleteBlock(code.shown, code.block).shown)).toBe("let a;\nx");
  });

  it("puts another source in its place", () => {
    const { shown, block } = pick(`a ${PICTURE} b`, "picture");
    const next = replaceBlock(shown, block, "![sea](/x)");
    expect(sourceOf(next.shown)).toBe("a ![sea](/x) b");
    expect(next.shown.pieces).toHaveLength(1);
  });
});
