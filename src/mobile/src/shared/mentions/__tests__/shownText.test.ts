import { describe, expect, it } from "vitest";
import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN, highlightColor } from "@shared/mentions/highlight";
import {
  aroundPieces,
  insertMention,
  NO_TEXT,
  showSource,
  sourceOf,
  splice,
  toShownIndex,
  toSourceIndex,
  typeInto,
  withoutNames,
  wrapSelection,
  type ShownText,
} from "@shared/mentions/shownText";
import { randomSource, SAMPLE, seeded } from "@shared/mentions/__tests__/sourceSamples";

const NOTE_1 = "[[[Notes|urn:uniffy:content:NOTE:ID-1]]]";
const NOTE_2 = "[[[Notes|urn:uniffy:content:NOTE:ID-2]]]";
const BOB = "[[[Bob Smith|urn:uniffy:content:USER:ID-3]]]";
const caret = (index: number) => ({ start: index, end: index });

function typeAt(shown: ShownText, start: number, end: number, insert: string): ShownText {
  const text = shown.text.slice(0, start) + insert + shown.text.slice(end);
  return typeInto(shown, text, { start, end });
}

describe("a source and what a field shows for it", () => {
  it("names everything in the sample and goes back letter for letter", () => {
    const shown = showSource(SAMPLE);
    expect(sourceOf(shown)).toBe(SAMPLE);
    expect(shown.text).toBe(`Two tags #policy and #compliance.

Two notes of one name @Notes and @Notes.

Plain text @Bob Smith is not a mention, @Bob Smith is one. Mail info@Notes.com stays text.

A label with money @Deal $& $1 $$.

Code \`[[[tag|inside code]]]\` stays.

| a | b |
| --- | --- |
| @Bob Smith | @Bob Smith |

first clip.mp4

second clip.mp4

tone one.mp3

tone two.mp3

Table of contents
`);
  });

  it.each([
    ["three tags", "[[[tag|policy]]] [[[tag|compliance]]] [[[tag|engineering]]]"],
    ["two videos", "[[[video|/v/1|first clip.mp4]]]\n\n[[[video|/v/2|second clip.mp4]]]"],
    ["two sounds", "[[[audio|/a/1|one.mp3]]]\n\n[[[audio|/a/2|two.mp3]]]"],
    ["two items of one name", `${NOTE_1} and ${NOTE_2}`],
    ["plain text beside a mention of the same name", `@Bob Smith and ${BOB}`],
    ["an address beside a mention of its host", `info@Notes.com and ${NOTE_1}`],
    ["a label with replacement signs", "[[[A $& b $1 $$|urn:uniffy:content:NOTE:ID-4]]]"],
    ["an escaped pipe in a table", "| [[[Bob Smith\\|urn:uniffy:content:USER:ID-3]]] | x |"],
  ])("keeps %s through typing at the end", (_, source) => {
    const shown = showSource(source);
    expect(sourceOf(shown)).toBe(source);
    const typed = typeAt(shown, shown.text.length, shown.text.length, "x");
    expect(sourceOf(typed)).toBe(`${source}x`);
  });

  it.each([
    ["[[[video|/v/1]]]", "Video"],
    ["[[[audio|/a/1|]]]", "Audio"],
    ["[[[video|/v/1|lecture [part 1].mp4]]]", "lecture [part 1].mp4"],
    ["[[[video|/v/1|take [2]]]]", "take [2]"],
    ["[[[toc]]]", "Table of contents"],
    ["\\[\\[\\[My Note\\|urn:uniffy:content:NOTE:1\\]\\]\\]", "@My Note"],
    ["[[[My\nNote|urn:uniffy:content:NOTE:1]]]", "@My Note"],
    ["[[[tag|urn:uniffy:content:NOTE:1]]]", "@tag"],
    ['<mark data-color="#4ade80">x</mark>', "<mark>x</mark>"],
    ["one\r\ntwo\rthree", "one\ntwo\nthree"],
  ])("shows %j as %j", (source, text) => {
    const shown = showSource(source);
    expect(shown.text).toBe(text);
    expect(sourceOf(shown)).toBe(source);
  });

  it.each([
    "`[[[tag|a]]]`",
    "``a ` [[[tag|a]]]``",
    "```js\n[[[tag|a]]]\n```",
    "- ~~~\n  [[[tag|a]]]\n  ~~~",
    "```\n[[[tag|a]]] never closed",
    "[[[a|b]] [[[no pipe]]] [[x|y]]",
    "[[[a\n\nb|urn:x]]]",
  ])("leaves %j as it is", (source) => {
    expect(showSource(source)).toEqual({ text: source, pieces: [] });
  });

  it("finds what stands behind a lone backtick or a closed block", () => {
    expect(showSource("a ` b [[[tag|x]]]").text).toBe("a ` b #x");
    expect(showSource("- a ` b\n- [[[tag|x]]] `").text).toBe("- a ` b\n- #x `");
    expect(showSource("```\na\n```\n[[[tag|x]]]").text).toBe("```\na\n```\n#x");
  });

  it("comes back unchanged for random sources", () => {
    const rand = seeded(3);
    for (let i = 0; i < 3000; i += 1) {
      const source = randomSource(rand, 14);
      expect(sourceOf(showSource(source))).toBe(source);
    }
  });
});

describe("typing", () => {
  it("keeps a mention that a letter touches from outside", () => {
    const shown = showSource(`a ${BOB} b`);
    expect(sourceOf(typeAt(shown, 2, 2, "x"))).toBe(`a x${BOB} b`);
    expect(sourceOf(typeAt(shown, 12, 12, "x"))).toBe(`a ${BOB}x b`);
  });

  it("makes plain text of a mention that changes inside", () => {
    const shown = showSource(`a ${BOB} b`);
    expect(sourceOf(typeAt(shown, 5, 5, "x"))).toBe("a @Boxb Smith b");
    expect(sourceOf(typeAt(shown, 11, 12, ""))).toBe("a @Bob Smit b");
  });

  it("removes a piece with all of its source", () => {
    const shown = showSource("x [[[video|/v/1|a.mp4]]] y [[[video|/v/2|b.mp4]]]");
    expect(sourceOf(typeAt(shown, 2, 7, ""))).toBe("x  y [[[video|/v/2|b.mp4]]]");
  });

  it("removes the one of two equal names that was selected", () => {
    const shown = showSource(`${NOTE_1} ${NOTE_2}`);
    expect(sourceOf(typeAt(shown, 0, 7, ""))).toBe(NOTE_2);
    expect(sourceOf(typeAt(shown, 6, 13, ""))).toBe(NOTE_1);
    const close = showSource(NOTE_1 + NOTE_2);
    expect(sourceOf(typeAt(close, 0, 6, ""))).toBe(NOTE_2);
    expect(sourceOf(typeAt(close, 6, 12, ""))).toBe(NOTE_1);
  });

  it("puts a letter that equals its neighbour outside of the mention", () => {
    const shown = showSource(NOTE_1);
    for (const cursor of [0, 1]) {
      expect(sourceOf(typeInto(shown, "@@Notes", caret(cursor)))).toBe(`@${NOTE_1}`);
    }
    expect(sourceOf(typeInto(shown, "@Notess", caret(6)))).toBe(`${NOTE_1}s`);
  });

  it("keeps the mentions between two places a keyboard changed at once", () => {
    const shown = showSource(`teh ${BOB} adn ${NOTE_1} end`);
    const fixed = typeInto(shown, "the @Bob Smith and @Notes end", caret(0));
    expect(sourceOf(fixed)).toBe(`the ${BOB} and ${NOTE_1} end`);
  });

  it("changes nothing but the edited place for random edits", () => {
    const rand = seeded(5);
    for (let i = 0; i < 4000; i += 1) {
      const source = randomSource(rand, 12);
      const shown = showSource(source);
      const start = rand(shown.text.length + 1);
      const end = Math.min(shown.text.length, start + (rand(3) === 0 ? rand(12) : 0));
      const insert = ["", "s", "@", " x", "@Notes", "\n"][rand(6)];
      const range = aroundPieces(shown, { start, end });
      const next = typeAt(shown, range.start, range.end, insert);
      // The input reports only the text, so a name typed over itself is no change.
      const isReplace = insert !== "" && range.start !== range.end;
      const head = source.slice(0, toSourceIndex(shown, range.start));
      const tail = source.slice(toSourceIndex(shown, range.end));
      if (!isReplace) expect(sourceOf(next)).toBe(head + insert + tail);

      const anywhere = typeAt(shown, start, end, insert);
      expect(anywhere.text).toBe(shown.text.slice(0, start) + insert + shown.text.slice(end));
      for (const piece of anywhere.pieces) {
        expect(shown.pieces.some((old) => old.raw === piece.raw)).toBe(true);
        const name = showSource(piece.raw).text;
        expect(anywhere.text.slice(piece.start, piece.end)).toBe(name);
      }
      const untouched = shown.pieces.filter((piece) => piece.end <= start || piece.start >= end);
      expect(anywhere.pieces.length).toBeGreaterThanOrEqual(untouched.length);
    }
  });
});

describe("places", () => {
  it("maps each place outside of a piece there and back", () => {
    const shown = showSource(SAMPLE);
    for (let index = 0; index <= shown.text.length; index += 1) {
      expect(toShownIndex(shown, toSourceIndex(shown, index))).toBe(index);
    }
    expect(toSourceIndex(shown, shown.text.length)).toBe(SAMPLE.length);
  });

  it("widens a selection to whole pieces and moves a cursor behind one", () => {
    const shown = showSource(`a ${BOB} b`);
    expect(aroundPieces(shown, { start: 4, end: 13 })).toEqual({ start: 2, end: 13 });
    expect(aroundPieces(shown, caret(4))).toEqual(caret(12));
    expect(aroundPieces(shown, caret(2))).toEqual(caret(2));
    expect(aroundPieces(shown, caret(99))).toEqual(caret(14));
  });

  it("blanks names, so a name is never read as Markdown", () => {
    const shown = showSource("[[[video|/v/1|1. intro.mp4]]] **b**");
    expect(withoutNames(shown)).toBe(`${"\uFFFC".repeat(12)} **b**`);
  });
});

describe("tools", () => {
  const notes = { label: "Notes", urn: "urn:uniffy:content:NOTE:ID-2" };

  it("adds a mention of its own beside one of the same name", () => {
    const shown = showSource(`${NOTE_1} and`);
    const { shown: next, selection } = insertMention(shown, caret(10), notes);
    expect(sourceOf(next)).toBe(`${NOTE_1} and ${NOTE_2} `);
    expect(selection).toEqual(caret(next.text.length));
  });

  it("spaces a mention in the middle of a line once", () => {
    const { shown, selection } = insertMention(showSource("see  it"), caret(4), notes);
    expect(sourceOf(shown)).toBe(`see ${NOTE_2} it`);
    expect(selection).toEqual(caret(11));
  });

  it("spaces a mention at the end of a line, and stays on that line", () => {
    const { shown, selection } = insertMention(showSource("see\n\nit"), caret(3), notes);
    expect(sourceOf(shown)).toBe(`see ${NOTE_2} \n\nit`);
    expect(selection).toEqual(caret(shown.text.indexOf("\n")));
  });

  it("escapes the pipe of a mention in a table row", () => {
    const { shown } = insertMention(showSource("| a | |"), caret(6), notes);
    expect(sourceOf(shown)).toBe("| a | [[[Notes\\|urn:uniffy:content:NOTE:ID-2]]] |");
  });

  it("writes a highlight the way the web does", () => {
    const shown = showSource("a word here");
    const marked = wrapSelection(shown, { start: 2, end: 6 }, HIGHLIGHT_OPEN, HIGHLIGHT_CLOSE);
    expect(marked.shown.text).toBe("a <mark>word</mark> here");
    expect(sourceOf(marked.shown)).toBe(
      'a <mark data-color="#f87171" style="background-color: rgba(248,113,113,0.35)">word</mark> here',
    );
    expect(marked.selection).toEqual({ start: 8, end: 12 });
    expect(showSource(sourceOf(marked.shown))).toEqual(marked.shown);
    expect(highlightColor('<mark data-color="#60a5fa">')).toBe("#60a5fa");
    expect(highlightColor('<mark class="x">')).toBe("#f87171");
  });

  it("splices into an empty text and around pieces", () => {
    expect(sourceOf(splice(NO_TEXT, 0, 0, showSource(BOB)))).toBe(BOB);
    const shown = showSource(`${NOTE_1}${BOB}`);
    expect(sourceOf(splice(shown, 6, 6, showSource(NOTE_2)))).toBe(NOTE_1 + NOTE_2 + BOB);
    expect(sourceOf(splice(shown, 0, 6, showSource(NOTE_2)))).toBe(NOTE_2 + BOB);
  });
});
