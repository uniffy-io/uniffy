import { describe, expect, it } from "vitest";
import { anchorInSource, anchorOnPage, createMarkFinder } from "@shared/comments/commentPlaces";
import type { Block, Inline } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import {
  lettersOfBlocks,
  lettersOfWords,
  markBlocks,
  marksOfWords,
  placesOfWords,
  quoteOfBlocks,
  quotesOfMarks,
} from "@shared/markdown/wordMarks";
import { createLetterReader } from "@shared/realtime/markdownLetters";

const MARIA = "[[[Maria|urn:uniffy:content:USER:1]]]";
const read = (source: string) => createLetterReader()(source);

/** The anchor of the part between two signs, as the editor of the phone makes it. */
function anchorIn(marked: string) {
  const [before, words, after] = marked.split("^");
  const source = before + words + after;
  const range = { start: before.length, end: before.length + words.length };
  return { source, anchor: anchorInSource(read(source), source, range) };
}

/** The words that carry a mark, run by run. */
function markedWords(blocks: readonly Block[]): string[] {
  const runs: string[] = [];
  const readWords = (words: readonly Inline[]) => {
    for (const word of words) {
      if (word.type === "comment") runs.push(lettersOfWords(word.children));
      else if ("children" in word) readWords(word.children);
    }
  };
  const readBlock = (block: Block) => {
    if (block.type === "paragraph" || block.type === "heading") readWords(block.children);
    else if (block.type === "table") block.rows.flat().forEach(readWords);
    else if (block.type === "quote") block.children.forEach(readBlock);
    else if (block.type === "list") block.items.forEach((item) => item.children.forEach(readBlock));
  };
  blocks.forEach(readBlock);
  return runs;
}

function marksIn(
  source: string,
  anchor: { from: number; to: number; text: string },
  page = source,
) {
  const blocks = parseMarkdown(page, "space");
  const marks = createMarkFinder()(read(source), lettersOfBlocks(blocks), [{ id: "c", anchor }]);
  return { marks, marked: markBlocks(blocks, marks), blocks };
}

describe("the place of a comment in the web editor", () => {
  it("counts each letter and each begin and end of a node", () => {
    expect(anchorIn("^Call^ Maria").anchor).toEqual({ from: 1, to: 5, text: "Call" });
    expect(anchorIn("# Plan\n\nCall **^Maria^** now").anchor).toEqual({
      from: 12,
      to: 17,
      text: "Maria",
    });
    // list, item and paragraph begin in front of the words of an item.
    expect(anchorIn("- one\n- ^two^").anchor).toEqual({ from: 10, to: 13, text: "two" });
    // table, row, cell and paragraph.
    expect(anchorIn("| ^a^ | b |\n| --- | --- |\n| c | d |").anchor).toMatchObject({ from: 4 });
    expect(anchorIn("| a | b |\n| --- | --- |\n| c | ^d^ |").anchor).toMatchObject({ from: 21 });
  });

  it("counts a picture, a line and a formula as the web draws them", () => {
    expect(anchorIn("![](https://a.b/c.png)\n\n^x^").anchor).toMatchObject({ from: 2 });
    expect(anchorIn("a\n\n---\n\n^x^").anchor).toMatchObject({ from: 5 });
    expect(anchorIn("so $a_1 = b$ ^x^").anchor).toMatchObject({ from: 6 });
    expect(anchorIn("$$\na = b\n$$\n\n^x^").anchor).toMatchObject({ from: 8 });
    expect(anchorIn("a\n\n<br />\n\n^x^").anchor).toMatchObject({ from: 6 });
  });

  it("leaves the spaces around the words out, and mentions out of the text", () => {
    expect(anchorIn("Call^ Maria ^now").anchor).toEqual({ from: 6, to: 11, text: "Maria" });
    expect(anchorIn(`^Ask ${MARIA} now^`).anchor).toEqual({ from: 1, to: 10, text: "Ask  now" });
    expect(anchorIn(`^${MARIA}^ now`).anchor).toBeNull();
    expect(anchorIn("one^ ^two").anchor).toBeNull();
  });

  it("joins the words of several blocks with a space, as the web does", () => {
    expect(anchorIn("^one\n\n- two^").anchor).toEqual({ from: 1, to: 11, text: "one two" });
  });
});

describe("a text of many kinds", () => {
  const SOURCE = `# Comments

This is a **test of comments** and more.

- Call the *printer*
- Ask ${MARIA} for the date
  - The inner item has a \`code word\` too
- Done

1. Not done

The formula $a^2 + b^2 = c^2$ stands here, and [a link](https://a.b) as well.

| Who | State |
| --- | --- |
| Print shop | Open |

> A quote.
> And a second line.

\`\`\`js
const launch = date;
\`\`\`

$$
x = y + 1
$$

---

Last words with a soft
line break.
`;

  // Read from the document that the web editor made of this source.
  const PLACES: [string, number][] = [
    ["Comments", 1],
    ["comments", 29],
    ["more", 42],
    ["printer", 60],
    ["the date", 81],
    ["code word", 114],
    ["too", 124],
    ["Done", 133],
    ["Not done", 143],
    ["The formula", 155],
    ["stands here", 169],
    ["link", 188],
    ["as well", 193],
    ["Who", 206],
    ["State", 213],
    ["Print shop", 224],
    ["Open", 238],
    ["A quote", 248],
    ["second", 263],
    ["launch", 284],
    ["y + 1", 304],
    ["Last words", 312],
    ["line break", 335],
  ];

  it("has each word where the web editor has it", () => {
    for (const [words, place] of PLACES) {
      const start = SOURCE.indexOf(words);
      const range = { start, end: start + words.length };
      const anchor = anchorInSource(read(SOURCE), SOURCE, range);
      expect(anchor).toEqual({ from: place, to: place + words.length, text: words });
    }
  });
});

describe("marks of comments on the page", () => {
  it("come back to the words they were made for, whatever stands around them", () => {
    for (const marked of [
      "Call ^Maria^ now",
      "Call **^Maria^** now",
      "- one\n  - ^two^\n\n> three",
      "| a | ^b c^ |\n| --- | --- |\n| b c | d |",
      "| a | b c |\n| --- | --- |\n| ^b c^ | d |",
      `Ask ^${MARIA} today^ or not`,
      "one\ntwo ^three\nfour^ five",
      "Done\n\n- Done\n- ^Done^\n- Done",
      "so $a_1 = b$ ^x^ and x",
    ]) {
      const { source, anchor } = anchorIn(marked);
      const { marked: blocks } = marksIn(source, anchor ?? { from: 0, to: 0, text: "" });
      const wanted = parseMarkdown(marked.split("^")[1], "space");
      expect(markedWords(blocks).join("")).toBe(lettersOfBlocks(wanted));
      // The first of equal words would be wrong here.
      const again = anchorOnPage(
        read(source),
        lettersOfBlocks(blocks),
        marksIn(source, anchor ?? { from: 0, to: 0, text: "" }).marks[0],
      );
      expect(again).toEqual(anchor);
    }
  });

  it("keep the marks of the text itself", () => {
    const { source, anchor } = anchorIn("Call ^**Maria** now^");
    expect(marksIn(source, anchor!).marked).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "text", text: "Call " },
          {
            type: "strong",
            children: [
              { type: "comment", ids: ["c"], children: [{ type: "text", text: "Maria" }] },
            ],
          },
          { type: "comment", ids: ["c"], children: [{ type: "text", text: " now" }] },
        ],
      },
    ]);
  });

  it("follow the words after an edit above them", () => {
    const { anchor } = anchorIn("Done here\n\nand ^Done^ there");
    const { marks } = marksIn("Oh. Done here\n\nand Done there", anchor!);
    expect(marks).toEqual([{ id: "c", start: 18, end: 22 }]);
  });

  it("stay at their own words while somebody writes above them or in them", () => {
    const findMarks = createMarkFinder();
    const { source, anchor } = anchorIn("Done\n\n- Done\n- ^Done^");
    const startIn = (text: string) =>
      findMarks(read(text), lettersOfBlocks(parseMarkdown(text, "space")), [
        { id: "c", anchor: anchor! },
      ]).map(({ start }) => start);
    expect(startIn(source)).toEqual([10]);
    for (const words of ["Well. ", "Well. It is done, ", "Well. It is done, all of it. "]) {
      expect(startIn(words + source)).toEqual([10 + words.length]);
    }
    expect(startIn(source)).toEqual([10]);
    expect(startIn("Done\n\n- Done\n- Do")).toEqual([]);
    expect(startIn("Done\n\n- Done\n- D")).toEqual([]);
    expect(startIn(source)).toEqual([10]);
  });

  it("go away with their words", () => {
    const { anchor } = anchorIn("Call ^Maria^ now");
    expect(marksIn("Call Mia now", anchor!).marks).toEqual([]);
  });

  it("know that the page leaves out a heading that repeats the title", () => {
    const source = "# Plan\n\nThe Plan is a Plan";
    const second = anchorIn("# Plan\n\nThe Plan is a ^Plan^").anchor!;
    expect(marksIn(source, second, "The Plan is a Plan").marks).toMatchObject([{ start: 14 }]);
    const title = anchorIn("# ^Plan^\n\nThe Plan is a Plan").anchor!;
    expect(marksIn(source, title, "The Plan is a Plan").marks).toEqual([]);
  });

  it("change only the blocks they stand in", () => {
    const { source, anchor } = anchorIn("one\n\n- two\n- ^three^\n\nfour");
    const { blocks, marked } = marksIn(source, anchor!);
    expect(marked[0]).toBe(blocks[0]);
    expect(marked[2]).toBe(blocks[2]);
    const items = (block: Block) => (block.type === "list" ? block.items : []);
    expect(items(marked[1])[0]).toBe(items(blocks[1])[0]);
    expect(items(marked[1])[1]).not.toBe(items(blocks[1])[1]);
    expect([...quotesOfMarks(marked).keys()]).toEqual(["c"]);
  });

  it("can overlap", () => {
    const blocks = markBlocks(parseMarkdown("one two three", "space"), [
      { id: "a", start: 0, end: 7 },
      { id: "b", start: 4, end: 13 },
    ]);
    const [{ children }] = blocks as Extract<Block, { type: "paragraph" }>[];
    expect(children.map((word) => marksOfWords([word]))).toEqual([["a"], ["b", "a"], ["b"]]);
  });
});

describe("the place of a paragraph on the page", () => {
  it("is found in lists, tables and quotes", () => {
    const blocks = parseMarkdown(
      "Done\n\n- Done\n  - Done\n\n---\n\n| Done | b |\n| --- | --- |\n| c | Done |\n\n> Done\n\n```\nDone\n```\n\nDone",
      "space",
    );
    const letters = lettersOfBlocks(blocks);
    const places = placesOfWords(blocks, "Done");
    expect(places).toHaveLength(7);
    for (const place of places) expect(letters.slice(place, place + 4)).toBe("Done");
  });
});

describe("the quote of a comment", () => {
  const quoteIn = (marked: string) => {
    const { source, anchor } = anchorIn(marked);
    return quotesOfMarks(marksIn(source, anchor!).marked).get("c");
  };

  it("holds the mentions that the stored words leave out", () => {
    const marked = `Ask ^${MARIA} when **something** is missing, or read ${MARIA}.^ Thanks`;
    expect(anchorIn(marked).anchor?.text).toBe(" when something is missing, or read .");
    expect(quoteIn(marked)).toBe(`${MARIA} when something is missing, or read ${MARIA}.`);
  });

  it("joins the words of several blocks, and leaves pictures out", () => {
    expect(quoteIn("^one $a_1$\n\n- `two`\n- ![](https://a.b/c.png) three^")).toBe(
      "one a₁ two three",
    );
  });

  it("is there for words that are selected in the source", () => {
    expect(quoteOfBlocks(parseMarkdown(`Ask **${MARIA}** now`, "space"))).toBe(`Ask ${MARIA} now`);
  });
});
