import { describe, expect, it } from "vitest";
import { wrapInCode } from "@shared/editor/closedBlocks";
import { formatsAt, takesMention, toggleFormat } from "@shared/editor/inlineEdits";
import { tokenizeLine, type InlineFormat } from "@shared/lib/markdownInline";
import { showSource, sourceOf } from "@shared/mentions/shownText";

/** "|" stands for the cursor, two of them for a selection. */
function read(marked: string) {
  const start = marked.indexOf("|");
  const end = marked.lastIndexOf("|");
  const shown = showSource(marked.replaceAll("|", ""));
  return { shown, selection: { start, end: end > start ? end - 1 : start } };
}

function press(marked: string, format: InlineFormat, isTyping = false): string {
  const { shown, selection } = read(marked);
  const edit = toggleFormat(shown, selection, format, isTyping);
  const { text } = edit.shown;
  const { start, end } = edit.selection;
  if (start === end) return `${text.slice(0, start)}|${text.slice(start)}`;
  return `${text.slice(0, start)}|${text.slice(start, end)}|${text.slice(end)}`;
}

const on = (marked: string) => {
  const { shown, selection } = read(marked);
  return [...formatsAt(shown, selection)];
};

it("lets an at sign ask for somebody in words, and not in code", () => {
  const asks = (marked: string) => {
    const { shown, selection } = read(marked);
    return takesMention(shown, selection);
  };
  expect(asks("ask @e|")).toBe(true);
  expect(asks("- **ask @|**")).toBe(true);
  expect(asks("`@e|`")).toBe(false);
  expect(asks("```\n@e|\n```")).toBe(false);
});

describe("a format button without a selection", () => {
  it.each([
    ["takes the word at the cursor", "a wo|rd b", "a **wo|rd** b"],
    ["takes the word that ends there", "word|", "**word|**"],
    ["takes it off again", "a **wo|rd** b", "a wo|rd b"],
    ["takes it off at the end of the words", "**word|**", "word|"],
    ["opens a pair where no word is", "a | b", "a **|** b"],
    ["closes an empty pair", "a **|** b", "a | b"],
    ["goes back into the words it left", "**word**|", "**word|**"],
    ["keeps another format", "*wo|rd*", "***wo|rd***"],
    ["takes off one of two", "***wo|rd***", "*wo|rd*"],
    ["takes off one inside of another", "**a *b|* c**", "a *b|* c"],
  ])("%s", (_, before, after) => expect(press(before, "bold")).toBe(after));

  it("leaves the words that were typed into its pair", () => {
    expect(press("**word|**", "bold", true)).toBe("**word**|");
  });

  it("writes a highlight as the web does", () => {
    const { shown, selection } = read("wo|rd");
    const edit = toggleFormat(shown, selection, "highlight");
    expect(sourceOf(edit.shown)).toMatch(/^<mark data-color="#f87171" style="[^"]+">word<\/mark>$/);
    expect(sourceOf(toggleFormat(edit.shown, edit.selection, "highlight").shown)).toBe("word");
  });
});

describe("a format button with a selection", () => {
  it.each([
    ["puts it on", "a |b c| d", "a **|b c|** d"],
    ["takes it off", "a **|b c|** d", "a |b c| d"],
    ["takes it off with the marks selected", "a |**b**| d", "a |b| d"],
    ["leaves the rest of the words", "**one |two| three**", "**one** |two| **three**"],
    ["leaves the words before", "**one |two|**", "**one** |two|"],
    ["leaves the space out", "a| b |c", "a| **b** |c"],
    ["joins what was on in part", "|a **b| c** d", "**|a b| c** d"],
    ["takes each line alone", "- |a\n- b|", "- **|a**\n- **b|**"],
    ["takes each line off", "- **|a**\n- **b|**", "- |a\n- b|"],
    ["does not cut another format", "a *b |c* d|", "a ***b |c* d|**"],
  ])("%s", (_, before, after) => expect(press(before, "bold")).toBe(after));
});

it.each([
  ["**a|**", ["bold"]],
  ["**a**|", []],
  ["***a|***", ["bold", "italic"]],
  ["__a|__ _b_", ["bold"]],
  ["_a|_", ["italic"]],
  ["snake_ca|se_name", []],
  ["~~a **b|**~~", ["bold", "strike"]],
  ["`**a|**`", ["code"]],
  ["**|a| b**", ["bold"]],
  ["**|a** b|", []],
  ["2 * 3| * 4", []],
])("shows what is on in %s", (marked, expected) => expect(on(marked)).toEqual(expected));

it("cuts a line into all of its letters", () => {
  const line = "a **b *c* d** `e*` <mark>f</mark> ~~g~~";
  const parts = tokenizeLine(line);
  expect(parts.map(({ text }) => text).join("")).toBe(line);
  expect(parts.find(({ text }) => text === "c")?.formats).toEqual(["bold", "italic"]);
  expect(parts.find(({ text }) => text === "e*")?.formats).toEqual(["code"]);
});

it("puts code marks on lines of their own", () => {
  const wrap = (marked: string) => {
    const { shown, selection } = read(marked);
    const edit = wrapInCode(shown, selection);
    const { text } = edit.shown;
    expect(edit.shown.pieces.map(({ kind }) => kind)).toEqual(["fence", "fenceEnd"]);
    return `${text.slice(0, edit.selection.start)}|${text.slice(edit.selection.start)}`;
  };
  expect(wrap("|")).toBe("```\n|\n```");
  expect(wrap("a|")).toBe("a\n```\n|\n```");
  expect(wrap("a |b| c")).toBe("a \n```\nb|\n```\n c");
});
