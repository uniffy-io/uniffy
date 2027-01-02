import { describe, expect, it } from "vitest";
import { placeForBlock, placeForWords, putBlock, putReference } from "@shared/editor/insertBlock";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { showSource, sourceOf, toSourceIndex, type ShownText } from "@shared/mentions/shownText";
import { addUploadSign, carryPlaces, uploadSign } from "@shared/mentions/uploadSigns";

const PICTURE = "![a.png](/api/files/ORG/ID)";
const VIDEO = "[[[video|/api/media/ORG/ID|a.mp4]]]";
const BOB = "[[[Bob Smith|urn:uniffy:content:USER:ID-3]]]";

/** A text with `|` at the cursor. */
function at(marked: string): { shown: ShownText; caret: number } {
  const caret = marked.indexOf("^");
  const shown = showSource(marked.replace("^", ""));
  return { shown, caret: caret - (marked.length - 1 - shown.text.length) };
}

/** Puts a sign at the cursor and the block in its place, as an upload does. */
function insertAt(marked: string, block = PICTURE): string {
  const { shown, caret } = at(marked);
  const signed = addUploadSign(shown, placeForBlock(shown, caret), "u1");
  const sign = uploadSign(signed, "u1");
  if (!sign) throw new Error("no sign");
  const cursor = { start: sign.end, end: sign.end };
  const { shown: next, selection } = putBlock(signed, sign, block, cursor);
  const text = sourceOf(next);
  expect(next.pieces.some((piece) => piece.kind === "upload")).toBe(false);
  const index = toSourceIndex(next, selection.start);
  return `${text.slice(0, index)}^${text.slice(index)}`;
}

describe("a file in the text", () => {
  it.each([
    ["an empty note", "^", `${PICTURE}\n\n^`],
    ["the end of the note", "One.^", `One.\n\n${PICTURE}\n\n^`],
    ["a line below a paragraph", "One.\n^", `One.\n\n${PICTURE}\n\n^`],
    ["an empty line between", "One.\n\n^\n\nTwo.", `One.\n\n${PICTURE}\n\n^\n\nTwo.`],
    ["right above a paragraph", "One.\n\n^\nTwo.", `One.\n\n${PICTURE}\n\n^\n\nTwo.`],
    ["the start of a paragraph", "^One.", `${PICTURE}\n\n^One.`],
    ["inside of a sentence", "One ^two.", `One\n\n${PICTURE}\n\n^two.`],
    ["a bold word", "One **two^ three** four", `One **two three** four\n\n${PICTURE}\n\n^`],
    ["a link", "See [the^ page](/x) now", `See [the page](/x) now\n\n${PICTURE}\n\n^`],
    ["a heading", "# One^ two\n\nText", `# One two\n\n${PICTURE}\n\n^\n\nText`],
    [
      "a table",
      "| a | b |\n| - | - |\n| 1^ | 2 |\n\nText",
      `| a | b |\n| - | - |\n| 1 | 2 |\n\n${PICTURE}\n\n^\n\nText`,
    ],
    ["code", "```js\nlet^ a;\n```\nText", `\`\`\`js\nlet a;\n\`\`\`\n\n${PICTURE}\n\n^\n\nText`],
    ["a list item", "- one^\n- two", `- one\n\n  ${PICTURE}^\n- two`],
    ["the middle of an item", "1. one^ two\n2. three", `1. one two\n\n   ${PICTURE}^\n2. three`],
    ["an item with a box", "- [ ] one^", `- [ ] one\n\n  ${PICTURE}^`],
    ["an empty item", "- one\n- ^", `- one\n- ${PICTURE}^`],
    ["a quote", "> one^\n\nText", `> one\n>\n> ${PICTURE}^\n\nText`],
    ["a line of a quote", "> one\n> ^", `> one\n>\n> ${PICTURE}^`],
  ])("stands as a block of its own in %s", (_, before, after) => {
    expect(insertAt(before)).toBe(after);
  });

  it("is read as a picture wherever it lands", () => {
    for (const text of ["One ^two", "- one^\n- two", "> one^", "- ^", "# a^b", "One\n^\nTwo"]) {
      const found = JSON.stringify(parseMarkdown(insertAt(text).replace("^", ""), "space"));
      expect(found).toContain('"kind":"picture"');
    }
  });

  it("keeps the names of the text whole", () => {
    expect(insertAt(`Hello ${BOB}^ there`, VIDEO)).toBe(`Hello ${BOB}\n\n${VIDEO}\n\n^there`);
  });

  it("leaves a cursor that is elsewhere at its words", () => {
    const signed = addUploadSign(showSource("One.\n\nTwo."), 4, "u1");
    const sign = uploadSign(signed, "u1") ?? { start: 0, end: 0 };
    const end = signed.text.length;
    const next = putBlock(signed, sign, PICTURE, { start: end, end });
    expect(sourceOf(next.shown)).toBe(`One.\n\n${PICTURE}\n\nTwo.`);
    expect(next.selection.start).toBe(next.shown.text.length);
    const before = putBlock(signed, sign, PICTURE, { start: 2, end: 2 });
    expect(before.selection.start).toBe(2);
  });

  it("keeps several files in their order", () => {
    let shown = showSource("One.\n\nTwo.");
    for (const id of ["u3", "u2", "u1"]) shown = addUploadSign(shown, 4, id);
    expect(sourceOf(shown)).toBe("One.\n\nTwo.");
    for (const id of ["u1", "u3", "u2"]) {
      const sign = uploadSign(shown, id) ?? { start: 0, end: 0 };
      shown = putBlock(shown, sign, `![${id}](/x)`, { start: 0, end: 0 }).shown;
    }
    expect(sourceOf(shown)).toBe("One.\n\n![u1](/x)\n\n![u2](/x)\n\n![u3](/x)\n\nTwo.");
  });
});

describe("the sign of a running upload", () => {
  it("is not in the source and moves with an edit of another person above it", () => {
    const from = addUploadSign(showSource(`One ${BOB}.\n\nTwo.`), 15, "u1");
    expect(sourceOf(from)).toBe(`One ${BOB}.\n\nTwo.`);
    const source = `Zero.\n\nOne ${BOB}.\n\nTwo.`;
    const next = carryPlaces(from, showSource(source), (index) => index + 7, 16);
    expect(sourceOf(next.shown)).toBe(source);
    const sign = uploadSign(next.shown, "u1");
    expect(next.shown.text.slice(0, sign?.start)).toBe("Zero.\n\nOne @Bob Smith.");
    expect(next.caret).toBe(sign?.end);
  });

  it("keeps the order of signs at one place", () => {
    let from = showSource("One.");
    for (const id of ["u2", "u1"]) from = addUploadSign(from, 4, id);
    const { shown } = carryPlaces(from, showSource("One."), (index) => index, 0);
    expect(shown.pieces.map((piece) => piece.upload)).toEqual(["u1", "u2"]);
  });
});

describe("a reference to a file", () => {
  const reference = { label: "plan.pdf", urn: "urn:uniffy:content:FILE:ID" };
  it("stays in its sentence and out of code", () => {
    const { shown, caret } = at("See ^ now");
    const range = { start: caret, end: caret };
    const next = putReference(shown, range, reference, range);
    expect(sourceOf(next.shown)).toBe("See [[[plan.pdf|urn:uniffy:content:FILE:ID]]] now");
    const code = at("```\nlet^ a;\n```");
    expect(placeForWords(code.shown, code.caret)).toBe(code.shown.text.length);
  });
});
