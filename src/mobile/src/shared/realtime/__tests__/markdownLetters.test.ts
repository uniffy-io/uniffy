import { describe, expect, it } from "vitest";
import { carryIndex } from "@shared/realtime/carryIndex";
import {
  createLetterReader,
  THING,
  toLetterPlace,
  toSourcePlace,
} from "@shared/realtime/markdownLetters";

const lettersOf = (source: string) => createLetterReader()(source);

/** The source with a sign at the place that belongs to the sign in the letters. */
function inSource(source: string, marked: string): string {
  const letters = lettersOf(source);
  const at = marked.indexOf("^");
  expect(marked.replace("^", "")).toBe(letters.text);
  const place = toSourcePlace(letters, at) ?? -1;
  return `${source.slice(0, place)}^${source.slice(place)}`;
}

function inLetters(marked: string): string {
  const at = marked.indexOf("^");
  const source = marked.replace("^", "");
  const letters = lettersOf(source);
  const place = toLetterPlace(letters, source, at) ?? -1;
  return `${letters.text.slice(0, place)}^${letters.text.slice(place)}`;
}

describe("letters of a note", () => {
  it("leaves marks out and keeps each letter at its place", () => {
    expect(inSource("# Plan\n\nCall **Maria** now", "Plan\nCall Ma^ria now")).toBe(
      "# Plan\n\nCall **Ma^ria** now",
    );
    expect(inSource("Call **Maria** now", "Call Maria ^now")).toBe("Call **Maria** ^now");
  });

  it("stays in front of the marks that begin or end at a cursor", () => {
    expect(inSource("Call **Maria** now", "Call ^Maria now")).toBe("Call ^**Maria** now");
    expect(inSource("Call **Maria** now", "Call Maria^ now")).toBe("Call **Maria^** now");
  });

  it("reads lists, quotes, links, code and escaped letters", () => {
    expect(
      inSource("- [ ] Send the [list](https://a.b) now\n- two", "Send the li^st now\ntwo"),
    ).toBe("- [ ] Send the [li^st](https://a.b) now\n- two");
    expect(inSource("> one\n> two `co de`", "one\ntw^o co de")).toBe("> one\n> tw^o `co de`");
    expect(inSource("> one\n> two `co de`", "one\ntwo co^ de")).toBe("> one\n> two `co^ de`");
    expect(inSource("2 \\* 3 &amp; 4", "2 * 3 & ^4")).toBe("2 \\* 3 &amp; ^4");
    expect(inSource("```js\nlet a;\n  let b;\n```", "let a;\n  le^t b;")).toBe(
      "```js\nlet a;\n  le^t b;\n```",
    );
  });

  it("counts a mention, a tag and a picture as one letter", () => {
    const mention = "[[[Maria|urn:uniffy:user:1]]]";
    expect(inSource(`Ask **${mention}** about it`, `Ask ${THING} ^about it`)).toBe(
      `Ask **${mention}** ^about it`,
    );
    expect(inLetters(`Ask [[[Ma^ria|urn:uniffy:user:1]]] now`)).toBe(`Ask ^${THING} now`);
    expect(inLetters(`Ask ${mention}^ now`)).toBe(`Ask ${THING}^ now`);
    expect(lettersOf("a\n\n![x](/p.png)\n\n---\n\nb").text).toBe(`a\n${THING}\n${THING}\nb`);
  });

  it("makes a line of each cell", () => {
    const table = "| Name | City |\n| --- | --- |\n| Ana | Sofia |";
    expect(inSource(table, "Name\nCity\nAna\nSo^fia")).toBe(
      "| Name | City |\n| --- | --- |\n| Ana | So^fia |",
    );
    expect(inLetters("| Name | City |\n| --- | --- |\n| Ana | Sofia |^")).toBe(
      "Name\nCity\nAna\nSofia^",
    );
    expect(inLetters("^| Name | City |\n| --- | --- |\n| Ana | Sofia |")).toBe(
      "^Name\nCity\nAna\nSofia",
    );
  });

  it("finds the block of a cursor that stands in marks or between blocks", () => {
    expect(inLetters("one\n\n^- two")).toBe("one\n^two");
    expect(inLetters("one\n\n-^ two")).toBe("one\n^two");
    expect(inLetters("one\n^\n- two")).toBe("one^\ntwo");
    expect(inLetters("one\n\n```j^s\nx\n```")).toBe("one\n^x");
    expect(inLetters("one *tw^o*\n\nx")).toBe("one tw^o\nx");
    expect(inLetters("```\nx\n```\n^\ntwo")).toBe("x\n^two");
    expect(inLetters("![x](/p.png)\n^\ntwo")).toBe(`${THING}\n^two`);
    expect(inLetters("```\nx\n```\n^")).toBe("x^");
  });

  it("keeps empty lines that an editor shows", () => {
    expect(inSource("one\n\n\n\ntwo", "one\n^\ntwo")).toBe("one\n\n^\n\ntwo");
    expect(inSource("\n\none", "^\none")).toBe("^\n\none");
    expect(inLetters("one\n\n^\n\ntwo")).toBe("one\n^\ntwo");
    const withNote = "one[^1]\n\n\n\ntwo\n\n[^1]: note";
    expect(inSource(withNote, `one${THING}\n^\ntwo\nnote`)).toBe(
      "one[^1]\n\n^\n\ntwo\n\n[^1]: note",
    );
  });

  it("reads line breaks of two letters", () => {
    expect(inSource("one\r\ntwo\r\n\r\nthree", "one\ntwo\nth^ree")).toBe(
      "one\r\ntwo\r\n\r\nth^ree",
    );
  });

  it("has nothing for an empty note", () => {
    expect(toSourcePlace(lettersOf(""), 0)).toBeNull();
    expect(toLetterPlace(lettersOf(""), "", 0)).toBeNull();
  });

  it("reads plain sentences as the parser does", () => {
    for (const source of ["One line.", "One line\nand another, with (words)."]) {
      // An address shows nothing and sends the whole text through the parser.
      expect(lettersOf(source)).toEqual(lettersOf(`${source}\n\n[a]: /b`));
    }
  });
});

describe("carryIndex", () => {
  it("moves with an edit in front of the place and stays for one behind it", () => {
    expect(carryIndex("one two", "one and two", 6)).toBe(10);
    expect(carryIndex("one two", "one two three", 2)).toBe(2);
  });

  it("goes behind text that arrives right at it, or stays when asked", () => {
    expect(carryIndex("ab", "abXY", 2)).toBe(4);
    expect(carryIndex("ab", "abXY", 2, true)).toBe(2);
    expect(carryIndex("ab\ncd", "ab\nnew\ncd", 3)).toBe(7);
  });

  it("rests at the last letter that both have", () => {
    expect(carryIndex("one big house", "one house", 6)).toBe(4);
    expect(carryIndex("one two", "one 2", 4)).toBe(4);
    expect(carryIndex("one two", "one 2", 7)).toBe(5);
  });

  it("keeps a place between two edits", () => {
    expect(carryIndex("a\nkeep this\nz", "aa\nkeep this\nzz", 6)).toBe(7);
  });
});
