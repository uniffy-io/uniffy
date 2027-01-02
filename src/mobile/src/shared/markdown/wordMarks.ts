import { formulaText } from "@shared/markdown/formulaWords";
import type { Block, Inline } from "@shared/markdown/markdownTree";
import { THING } from "@shared/realtime/markdownLetters";

/** Words of a text that stand out, as places between its letters. */
export type WordMark = { id: string; start: number; end: number };

const BETWEEN_BLOCKS = "\n";

/** The letters a reader sees. What is no text, such as a mention, is one letter. */
export function lettersOfWords(words: readonly Inline[]): string {
  return words
    .map((word) => {
      if ("children" in word) return lettersOfWords(word.children);
      if (word.type === "text" || word.type === "code") return word.text;
      return word.type === "break" ? "\n" : THING;
    })
    .join("");
}

const known = new WeakMap<Block, string>();

function lettersOfBlock(block: Block): string {
  let letters = known.get(block);
  if (letters === undefined) {
    letters = readBlock(block);
    known.set(block, letters);
  }
  return letters;
}

function readBlock(block: Block): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return lettersOfWords(block.children);
    case "quote":
      return lettersOfBlocks(block.children);
    case "list":
      return block.items.map(({ children }) => lettersOfBlocks(children)).join(BETWEEN_BLOCKS);
    case "footnotes":
      return block.notes.map(({ children }) => lettersOfBlocks(children)).join(BETWEEN_BLOCKS);
    case "table":
      return block.rows.flat().map(lettersOfWords).join(BETWEEN_BLOCKS);
    case "code":
      return block.text;
    case "space":
      return "";
    default:
      return THING;
  }
}

/** The letters of a whole text, with a line break between two blocks. */
export function lettersOfBlocks(blocks: readonly Block[]): string {
  return blocks.map(lettersOfBlock).join(BETWEEN_BLOCKS);
}

function marksIn(marks: readonly WordMark[], start: number, end: number): readonly WordMark[] {
  return marks.filter((mark) => mark.start < end && mark.end > start);
}

/** Goes through parts that follow each other, and changes only those with a mark in them. */
function markEach<Part>(
  parts: readonly Part[],
  lettersOf: (part: Part) => string,
  at: number,
  marks: readonly WordMark[],
  change: (part: Part, at: number, marks: readonly WordMark[]) => Part,
): Part[] {
  let next = at;
  return parts.map((part) => {
    const start = next;
    next += lettersOf(part).length + BETWEEN_BLOCKS.length;
    const own = marksIn(marks, start, next - BETWEEN_BLOCKS.length);
    return own.length > 0 ? change(part, start, own) : part;
  });
}

function markWords(words: readonly Inline[], at: number, marks: readonly WordMark[]): Inline[] {
  let next = at;
  return words.flatMap((word): Inline[] => {
    const start = next;
    next += lettersOfWords([word]).length;
    const end = next;
    const own = marksIn(marks, start, end);
    if (own.length === 0) return [word];
    if ("children" in word) return [{ ...word, children: markWords(word.children, start, own) }];
    if (word.type !== "text" && word.type !== "code") {
      return [{ type: "comment", ids: own.map(({ id }) => id), children: [word] }];
    }
    const edges = own.flatMap((mark) => [Math.max(mark.start, start), Math.min(mark.end, end)]);
    const cuts = [...new Set([start, ...edges, end])].sort((a, b) => a - b);
    return cuts.slice(1).map((cut, i): Inline => {
      const piece = { type: word.type, text: word.text.slice(cuts[i] - start, cut - start) };
      const ids = marksIn(own, cuts[i], cut).map(({ id }) => id);
      return ids.length > 0 ? { type: "comment", ids, children: [piece] } : piece;
    });
  });
}

function markBlock(block: Block, at: number, marks: readonly WordMark[]): Block {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return { ...block, children: markWords(block.children, at, marks) };
    case "quote":
      return { ...block, children: markFrom(block.children, at, marks) };
    case "list":
      return { ...block, items: markHolders(block.items, at, marks) };
    case "footnotes":
      return { ...block, notes: markHolders(block.notes, at, marks) };
    case "table": {
      const cells = markEach(block.rows.flat(), lettersOfWords, at, marks, markWords);
      const columns = block.rows[0]?.length ?? 0;
      return {
        ...block,
        rows: block.rows.map((_, i) => cells.slice(i * columns, (i + 1) * columns)),
      };
    }
    default:
      return block;
  }
}

function markHolders<Holder extends { children: Block[] }>(
  holders: readonly Holder[],
  at: number,
  marks: readonly WordMark[],
): Holder[] {
  return markEach(
    holders,
    ({ children }) => lettersOfBlocks(children),
    at,
    marks,
    (holder, start, own) => ({ ...holder, children: markFrom(holder.children, start, own) }),
  );
}

function markFrom(blocks: readonly Block[], at: number, marks: readonly WordMark[]): Block[] {
  return markEach(blocks, lettersOfBlock, at, marks, markBlock);
}

/** The same blocks, with the words of each mark as such. Code has no marks, as on the web. */
export function markBlocks(blocks: Block[], marks: readonly WordMark[]): Block[] {
  if (marks.length === 0) return blocks;
  // The last one of a word is the shortest, or it could not be reached below a longer one.
  const ordered = [...marks].sort((a, b) => b.end - b.start - (a.end - a.start));
  return markFrom(blocks, 0, ordered);
}

/** The ids of the marks in some words. */
export function marksOfWords(words: readonly Inline[]): string[] {
  return words.flatMap((word) => {
    if (!("children" in word)) return [];
    const inner = marksOfWords(word.children);
    return word.type === "comment" ? [...word.ids, ...inner] : inner;
  });
}

/** Every paragraph, heading and cell, with the place of its first letter. */
function wordParts(blocks: readonly Block[]): { at: number; words: readonly Inline[] }[] {
  const parts: { at: number; words: readonly Inline[] }[] = [];
  let at = 0;
  const addWords = (words: readonly Inline[]) => {
    parts.push({ at, words });
    at += lettersOfWords(words).length + BETWEEN_BLOCKS.length;
  };
  const read = (children: readonly Block[]) => {
    // Something without a part inside still has a line of its own.
    if (children.length === 0) at += BETWEEN_BLOCKS.length;
    for (const block of children) {
      if (block.type === "paragraph" || block.type === "heading") addWords(block.children);
      else if (block.type === "table") block.rows.flat().forEach(addWords);
      else if (block.type === "quote") read(block.children);
      else if (block.type === "list") block.items.forEach((item) => read(item.children));
      else if (block.type === "footnotes") block.notes.forEach((note) => read(note.children));
      else at += lettersOfBlock(block).length + BETWEEN_BLOCKS.length;
    }
  };
  read(blocks);
  return parts;
}

/** Where paragraphs, headings and cells with exactly these letters begin. */
export function placesOfWords(blocks: readonly Block[], letters: string): number[] {
  return wordParts(blocks).flatMap(({ at, words }) =>
    lettersOfWords(words) === letters ? [at] : [],
  );
}

/** Words as a quote has them: a mention as it is stored, and nothing for a picture or a footnote. */
function quoteOfWords(words: readonly Inline[]): string {
  return words
    .map((word) => {
      if ("children" in word) return quoteOfWords(word.children);
      switch (word.type) {
        case "text":
        case "code":
          return word.text;
        case "math":
          return formulaText(word.text);
        case "break":
          return " ";
        case "mention":
          return `[[[${word.label}|${word.urn}]]]`;
        case "tag":
          return `#${word.name}`;
        default:
          return "";
      }
    })
    .join("");
}

function marksWithWords(words: readonly Inline[]): { id: string; quote: string }[] {
  return words.flatMap((word) => {
    if (!("children" in word)) return [];
    if (word.type !== "comment") return marksWithWords(word.children);
    const quote = quoteOfWords(word.children);
    return word.ids.map((id) => ({ id, quote }));
  });
}

/** The marks that a text shows, each with its words and their mentions. */
export function quotesOfMarks(blocks: readonly Block[]): Map<string, string> {
  const quotes = new Map<string, string>();
  for (const { words } of wordParts(blocks)) {
    const begun = new Set<string>();
    for (const { id, quote } of marksWithWords(words)) {
      const before = quotes.get(id);
      const gap = before === undefined || begun.has(id) ? "" : " ";
      quotes.set(id, `${before ?? ""}${gap}${quote}`);
      begun.add(id);
    }
  }
  return quotes;
}

/** All words of a text, as a quote has them. */
export function quoteOfBlocks(blocks: readonly Block[]): string {
  return wordParts(blocks)
    .map(({ words }) => quoteOfWords(words))
    .join(" ");
}
