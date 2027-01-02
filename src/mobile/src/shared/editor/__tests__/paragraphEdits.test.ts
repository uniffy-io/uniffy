import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editor } from "@shared/editor/__tests__/editorInput";
import type { Block } from "@shared/markdown/markdownTree";
import { plainText } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const TABLE = "| a |\n| - |\n| 1 |";
const PICTURE = "![](/api/files/ORG/ID)";

const enter = (marked: string) => editor(marked).type("\n").shown;
const backspace = (marked: string) => editor(marked).backspace().shown;

/** The kind and the words of each block as a reader sees them. */
const read = (source: string): string[] =>
  parseMarkdown(source, "space").flatMap((block: Block) => {
    if (block.type === "quote") return read(block.children.map(sourceless).join("\n\n"));
    return [sourceless(block)];
  });
const sourceless = (block: Block): string =>
  block.type === "paragraph" || block.type === "heading" ? plainText(block.children) : block.type;

it.each([
  ["- a^", "- a\n- b^"],
  ["- a\n- ^", "- a\n\nb^"],
  ["3. a^\n4. z", "3. a\n4. b^\n5. z"],
  ["a^", "a\n\nb^"],
  ["**a^ c**", "**a**\n\nb^**c**"],
  ["```\na^\n```", "```\na\nb^\n```"],
])("answers an Enter that arrives together with the next letter in %j", (before, after) => {
  expect(editor(before).type("\nb").shown).toBe(after);
});

it("leaves pasted lines as they are", () => {
  expect(editor("- a^").type("\nbc").shown).toBe("- a\nbc^");
});

describe("Enter in words", () => {
  it.each([
    ["starts a paragraph", "a^", "a\n\n^"],
    ["cuts a paragraph in two", "one^ two", "one\n\n^two"],
    ["makes room above a paragraph", "a\n\n^b", "a\n\n\n\n^b"],
    ["keeps the next paragraph apart", "a^\n\nb", "a\n\n^\n\nb"],
    ["keeps a line right below apart", "a^\nb", "a\n\n^\n\nb"],
    ["leaves a heading", "# a^", "# a\n\n^"],
    ["cuts a heading in two", "## one ^two", "## one \n\n## ^two"],
    ["makes room above a heading", "# ^a", "\n\n# ^a"],
    ["goes on with a quote", "> a^", "> a\n>\n> ^"],
    ["cuts a quote in two", "> one^ two", "> one\n>\n> ^two"],
    ["goes on with a heading in a quote", "> # a^", "> # a\n>\n> ^"],
    ["leaves a quote from an empty line", "> a\n>\n> ^", "> a\n\n^"],
    ["leaves the inner quote first", "> > a\n> >\n> > ^", "> > a\n>\n> ^"],
    ["goes behind a line across the page", "---^", "---\n\n^"],
  ])("%s", (_, before, after) => expect(enter(before)).toBe(after));

  it.each([
    ["an empty line", "a\n\n^", "a\n\n\n^"],
    ["code", "```\na^\n```", "```\na\n^\n```"],
    ["code that is not closed yet", "```ts^", "```ts\n^"],
    ["a table that is written by hand", "| a | b |^", "| a | b |\n^"],
    ["a formula that is written by hand", "$$^", "$$\n^"],
  ])("is one line break in %s", (_, before, after) => expect(enter(before)).toBe(after));

  it("starts a paragraph behind a closed block", () => {
    for (const block of [TABLE, PICTURE, "```\na\n```", "$$a$$", "[[[toc]]]"]) {
      expect(editor(`${block}^`).type("\n").type("x").source).toBe(`${block}\n\nx`);
    }
  });

  it("ends the formats of a line and begins them again", () => {
    expect(enter("**a^**")).toBe("**a**\n\n^");
    expect(enter("**one^ two**")).toBe("**one**\n\n^**two**");
    expect(enter("a ***one ^two*** b")).toBe("a ***one***\n\n^***two*** b");
    expect(enter("**^a**")).toBe("\n\n^**a**");
    expect(enter("a ****^")).toBe("a ****\n\n^");
    expect(enter("- ~~one^ two~~")).toBe("- ~~one~~\n- ^~~two~~");
    const mark = '<mark data-color="#60a5fa" style="x">';
    const at = editor(`${mark}one^ two</mark>`).type("\n");
    expect(at.source).toBe(`${mark}one</mark>\n\n${mark}two</mark>`);
  });

  it("takes an empty pair of marks away", () => {
    const at = editor("a^");
    at.field.edit({ text: "a ****", pieces: [] }, { start: 4, end: 4 });
    expect(at.select(4, 4).type("\n").shown).toBe("a \n\n^");
  });

  it("reads the same for one Enter and for two", () => {
    const once = editor("sugar^").type("\n").type("milk").type("\n").type("lemons");
    const twice = editor("sugar^").type("\n").type("\n").type("milk").type("\n").type("\n");
    expect(once.source).toBe("sugar\n\nmilk\n\nlemons");
    expect(read(once.source)).toEqual(["sugar", "milk", "lemons"]);
    expect(read(twice.type("lemons").source)).toEqual(["sugar", "milk", "lemons"]);
  });

  it("takes keys that come faster than the answer", () => {
    const letter = editor("milk^").report("milk\n", 5).report("milk\nx", 6);
    expect(letter.shown).toBe("milk\n\nx^");
    // The second Enter makes the text that the first one was answered with.
    const twice = editor("milk^").report("milk\n", 5).report("milk\n\n", 6);
    expect(twice.shown).toBe("milk\n\n^");
  });

  it("takes keys that waited for a slow page", () => {
    const at = editor("milk^").report("milk\n", 5);
    vi.advanceTimersByTime(3000);
    at.field.handedOver();
    expect(at.report("milk\nx", 6).shown).toBe("milk\n\nx^");
  });

  it("takes the word that the keyboard corrects with the key", () => {
    expect(editor("bring teh^").select(6, 9).type("the\n").shown).toBe("bring the\n\n^");
  });

  it("leaves pasted lines as they are", () => {
    expect(editor("a^").type("\nb\nc").source).toBe("a\nb\nc");
  });
});

describe("Backspace at the start of a paragraph", () => {
  it.each([
    ["joins it with the one above", "a\n\n^b", "a^b"],
    ["takes an empty paragraph out", "a\n\n^", "a^"],
    ["takes an empty paragraph out between two others", "a\n\n^\n\nb", "a^\n\nb"],
    ["keeps the next one apart", "a\n\n^\nb", "a^\n\nb"],
    ["takes one empty line of many", "a\n\n\n^b", "a\n\n^b"],
    ["steps over the line between two paragraphs", "a\n^\nb", "a^\n\nb"],
    ["joins a further line of a paragraph", "a\n^b", "a^b"],
    ["joins an item", "- a\n\n^b", "- a^b"],
    ["joins a heading", "# a\n\n^b", "# a^b"],
    ["joins inside of a quote", "> a\n>\n> ^b", "> a^b"],
    ["joins a further line of a quote", "> a\n> ^b", "> a^b"],
    ["takes the first line out of a quote", "x\n\n> ^a", "x\n\n^a"],
    ["takes a line across the page away", "a\n\n---\n\n^b", "a\n\n^b"],
    ["takes one sign of a heading", "### ^a", "## ^a"],
    ["makes plain words of a heading", "# ^a", "^a"],
    ["does nothing of its own in words", "a\n\nbc^d", "a\n\nb^d"],
  ])("%s", (_, before, after) => expect(backspace(before)).toBe(after));

  it("leaves a block above whole", () => {
    expect(editor("```\na\n```\n\n^b").backspace().source).toBe("```\na\n```\n\nb");
    expect(editor(`${PICTURE}\n\n^b`).backspace().source).toBe(`${PICTURE}\n\nb`);
    expect(editor(`a\n\n^${PICTURE}`).backspace().source).toBe(`a\n\n${PICTURE}`);
    expect(editor(`${PICTURE}\n\n^`).backspace().source).toBe(PICTURE);
  });

  it("takes back what Enter did", () => {
    for (const source of ["a^", "one^two", "> a^", "# a^", "a^\n\nb", "- a^\n\nb"]) {
      const at = editor(source).type("\n");
      if (source.startsWith("-")) at.backspace();
      expect(at.backspace().shown, source).toBe(source);
    }
  });
});

describe("words on an empty line", () => {
  it.each([
    ["between two paragraphs", "a\n^\nb", "x", "a\n\nx^\n\nb"],
    ["right below words", "a\n^", "x", "a\n\nx^"],
    ["right below an item", "- a\n^", "x", "- a\n\nx^"],
    ["right above dashes", "a\n\n^\n---", "x", "a\n\nx^\n\n---"],
    ["in a quote", "> a\n> ^\n> b", "x", "> a\n>\n> x^\n>\n> b"],
    ["right below a table that is written by hand", "| a | b |\n^", "x", "| a | b |\n\nx^"],
  ])("are a paragraph of their own %s", (_, before, insert, after) =>
    expect(editor(before).type(insert).shown).toBe(after),
  );

  it.each([
    ["a next item", "- a\n^", "-", "- a\n-^"],
    ["a next row", "| a | b |\n^", "|", "| a | b |\n|^"],
    ["a formula", "$$\n^", "x", "$$\nx^"],
    ["code", "```\na\n^", "x", "```\na\nx^"],
    ["words that stand apart", "a\n\n^\n\nb", "x", "a\n\nx^\n\nb"],
    ["a space", "a\n^\nb", " ", "a\n ^\nb"],
  ])("leave %s alone", (_, before, insert, after) =>
    expect(editor(before).type(insert).shown).toBe(after),
  );

  it("take the next letter that comes before the answer", () => {
    const at = editor("a\n^\nb");
    at.report("a\nx\nb", 3).report("a\nxy\nb", 4);
    expect(at.shown).toBe("a\n\nxy^\n\nb");
  });
});
