import { INLINE_MATH } from "@shared/markdown/parseMarkdown";
import { isPlain } from "@shared/markdown/isPlain";
import { readBlocks, rangeOf, type Node, type Nodes } from "@shared/markdown/sourceBlocks";
import { splitMarkdown } from "@shared/markdown/splitMarkdown";
import { lineStartOf } from "@shared/lib/lineStart";
import { findPieces } from "@shared/mentions/pieces";

/** Stands for what is no text: a mention, a picture, a line. */
export const THING = "\uFFFC";

/** Letters that the web editor draws in another way. A formula in a sentence is one thing there. */
type Drawn = { at: number; length: number; isThing?: boolean };

/** The letters of one paragraph, heading, cell or code, without marks. */
type WordBlock = {
  letters: string;
  /** Where the source of this block begins, its marks included. */
  start: number;
  /** The place in the source behind each letter. The first one is where the words begin. */
  ends: number[];
  /** Where the source of code or of a thing ends. An editor shows no cursor in the lines below it. */
  closedEnd?: number;
  /** How many nodes of the web editor begin right in front of it, and end right behind it. */
  opens: number;
  closes: number;
  drawn?: readonly Drawn[];
};

/** What a reader sees of a text, letter for letter, and where each letter stands in its source. */
export type MarkdownLetters = {
  /** Blocks are apart by a line break. */
  text: string;
  blocks: readonly { at: number; from: number; block: WordBlock }[];
};

// A reference keeps its length, so every place in the source stays the same. Private letters are
// no punctuation to the parser.
const FIRST = "\uE000";
const MIDDLE = "\uE002";
const BLOCK_MIDDLE = "\uE003";
const LAST = "\uE001";

const FRONT_MATTER = /^(---|\+\+\+)\n[\s\S]*?\n\1(?=\n|$)/;
const LINE_TAG = /^<br\s*\/?>$/i;
const SILENT_HTML = /^(?:<\/?(?:u|mark)\b[^>]*>|<!--uniffy:[^>]*-->)$/i;
const ENTITY = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/iy;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const BEFORE_WORDS = /[ \t>]/;
// What stands alone in its paragraph and then is a block without words.
const BLOCK_THING = /^(?:!\[|\uE000\uE003)/;
const INLINE_FORMULA = new RegExp(INLINE_MATH.source, "gu");
const FORMULA_BLOCK = /^(\$\$[ \t]*\n)[\s\S]*?(\n?[ \t]*\$\$)$/;
const REMEMBERED_PARTS = 800;

function holdReferences(source: string): string {
  let held = "";
  let at = 0;
  for (const { start, end, kind } of findPieces(source)) {
    if (kind === "mark" || kind === "newline") continue;
    const middle = kind === "mention" || kind === "tag" ? MIDDLE : BLOCK_MIDDLE;
    held += source.slice(at, start) + FIRST + middle.repeat(end - start - 2) + LAST;
    at = end;
  }
  return held + source.slice(at);
}

/** Reads the letters of one block out of its nodes, and finds each of them in the source. */
class BlockReader {
  letters = "";
  readonly ends: number[];
  readonly drawn: Drawn[] = [];

  constructor(
    private readonly source: string,
    private at: number,
  ) {
    this.ends = [at];
  }

  private add(letter: string, end: number): void {
    this.letters += letter;
    this.ends.push(end);
    this.at = end;
  }

  thing(node: Node, letter = THING): void {
    this.add(letter, node.position?.end.offset ?? this.at);
  }

  read(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (node.type === "text") {
        // Spaces in front of a line break are not part of the words.
        const from = this.letters.length;
        this.words(node.value.replace(/[ \t]+(?=\n)/g, ""), this.startOf(node), true);
        for (const { 0: formula, index } of this.letters.slice(from).matchAll(INLINE_FORMULA)) {
          this.drawn.push({ at: from + index, length: formula.length, isThing: true });
        }
      } else if (node.type === "inlineCode") {
        const from = this.startOf(node);
        const marks = /^`*/.exec(this.source.slice(from))?.[0].length ?? 0;
        this.words(node.value, from + marks, false);
      } else if (node.type === "break") this.thing(node, "\n");
      else if (node.type === "html") {
        if (LINE_TAG.test(node.value)) this.thing(node, "\n");
        else if (!SILENT_HTML.test(node.value)) this.thing(node);
      } else if ("children" in node) this.read(node.children as Nodes);
      else this.thing(node);
    }
  }

  private startOf(node: Node): number {
    return node.position?.start.offset ?? this.at;
  }

  /** From the first letter that the source does not have, all stay at the last one that it has. */
  words(value: string, from: number, hasEscapes: boolean): void {
    const { source } = this;
    let at = from;
    let isLineStart = true;
    let isLost = false;
    for (let i = 0; i < value.length; i += 1) {
      const letter = value[i];
      const isSkipped = () =>
        (isLineStart && BEFORE_WORDS.test(source[at] ?? "")) ||
        (letter === "\n" && /[ \t]/.test(source[at] ?? ""));
      let size = isLost ? 0 : this.sizeAt(at, value, i, hasEscapes);
      while (size === 0 && !isLost) {
        if (isSkipped()) size = this.sizeAt((at += 1), value, i, hasEscapes);
        else isLost = true;
      }
      at += size;
      if (letter === FIRST) i = value.indexOf(LAST, i);
      if (letter === "\n") isLineStart = true;
      else if (!BEFORE_WORDS.test(letter)) isLineStart = false;
      this.add(letter === FIRST ? THING : letter, isLost ? this.at : at);
    }
  }

  /** How many letters of the source stand for one letter of the words. */
  private sizeAt(at: number, value: string, index: number, hasEscapes: boolean): number {
    const { source } = this;
    const letter = value[index];
    if (letter === FIRST) return source[at] === FIRST ? source.indexOf(LAST, at) + 1 - at : 0;
    if (
      hasEscapes &&
      source[at] === "\\" &&
      source[at + 1] === letter &&
      PUNCTUATION.test(letter)
    ) {
      return 2;
    }
    if (hasEscapes && source[at] === "&") {
      ENTITY.lastIndex = at;
      const entity = ENTITY.exec(source)?.[0];
      if (entity && !value.startsWith(entity, index)) return entity.length;
    }
    return source[at] === letter ? 1 : 0;
  }
}

/** Puts nodes around blocks, as the web editor has them around their words. */
function within(nodes: number, blocks: WordBlock[]): WordBlock[] {
  return blocks.map((block, i) => ({
    ...block,
    opens: block.opens + (i === 0 ? nodes : 0),
    closes: block.closes + (i === blocks.length - 1 ? nodes : 0),
  }));
}

const BARE = { opens: 0, closes: 0 };
const IN_ONE = { opens: 1, closes: 1 };

function blocksOf(nodes: readonly Node[], source: string): WordBlock[] {
  const wordsIn = (node: Node, children: readonly Node[]): WordBlock => {
    const { start, end } = rangeOf(node);
    const first = children[0]?.position?.start.offset;
    const reader = new BlockReader(source, first ?? end);
    reader.read(children);
    const { letters, ends, drawn } = reader;
    const block = { letters, start, ends, drawn, ...IN_ONE };
    const formula = FORMULA_BLOCK.exec(letters);
    if (formula) {
      const [, { length: open }, { length: close }] = formula;
      const marks = [
        { at: 0, length: open },
        { at: letters.length - close, length: close },
      ];
      return { ...block, drawn: marks };
    }
    if (letters !== THING) return block;
    const isBlock = node.type === "paragraph" && BLOCK_THING.test(source.slice(start, end));
    return { ...block, closedEnd: end, ...(isBlock ? BARE : null) };
  };
  return nodes.flatMap((node): WordBlock[] => {
    const { start, end } = rangeOf(node);
    switch (node.type) {
      case "paragraph":
      case "heading":
        return [wordsIn(node, node.children)];
      case "table":
        return within(
          1,
          node.children.flatMap((row) =>
            within(
              1,
              row.children.flatMap((cell) =>
                within(1, [wordsIn(cell as unknown as Node, cell.children)]),
              ),
            ),
          ),
        );
      case "list":
      case "listItem":
      case "blockquote":
      case "footnoteDefinition": {
        const inner = blocksOf(node.children as Nodes, source);
        if (inner.length > 0 || node.type === "list") return within(1, inner);
        return within(1, [{ letters: "", start, ends: [end], ...IN_ONE }]);
      }
      case "code": {
        const isFenced = /^[`~]{3}/.test(source.slice(start, start + 3));
        const lineEnd = source.indexOf("\n", start);
        const from = !isFenced ? start : lineEnd < 0 ? end : Math.min(lineEnd + 1, end);
        const reader = new BlockReader(source, from);
        reader.words(node.value, from, false);
        return [{ letters: reader.letters, start, ends: reader.ends, closedEnd: end, ...IN_ONE }];
      }
      case "html": {
        const ends = [start, end];
        // The web editor makes an empty paragraph of a line break that stands alone.
        if (LINE_TAG.test(node.value))
          return [{ letters: "\n", start, ends, ...IN_ONE, drawn: [{ at: 0, length: 1 }] }];
        return [{ letters: THING, start, ends, ...IN_ONE }];
      }
      case "definition":
        return [];
      default:
        return [{ letters: THING, start, ends: [start, end], closedEnd: end, ...BARE }];
    }
  });
}

const emptyBlock = (at: number): WordBlock => ({ letters: "", start: at, ends: [at], ...IN_ONE });

/** An editor keeps more than one empty line as empty paragraphs, one for each two line breaks. */
function emptyBlocks(source: string, from: number, to: number, isFirst: boolean): WordBlock[] {
  const gap = source.slice(from, to);
  const breaks = (gap.match(/\n/g)?.length ?? 0) - (isFirst ? 0 : 2);
  let at = isFirst ? 0 : gap.indexOf("\n", gap.indexOf("\n") + 1) + 1;
  return Array.from({ length: Math.max(0, Math.floor(breaks / 2)) }, () => {
    const block = emptyBlock(from + at);
    at = gap.indexOf("\n", gap.indexOf("\n", at) + 1) + 1;
    return block;
  });
}

function readPart(part: string): WordBlock[] {
  if (isPlain(part)) {
    const ends = Array.from({ length: part.length + 1 }, (_, i) => i);
    return [{ letters: part, start: 0, ends, drawn: [], ...IN_ONE }];
  }
  let last = 0;
  return readBlocks(part).flatMap((node, i) => {
    const { start, end } = rangeOf(node);
    const empty = i === 0 ? [] : emptyBlocks(part, last, start, false);
    last = end;
    return [...empty, ...blocksOf([node], part)];
  });
}

/** Reads the letters of a text again and again, and parses only the parts that changed. */
export function createLetterReader(): (markdown: string) => MarkdownLetters {
  const remembered = new Map<string, WordBlock[]>();
  let last: { markdown: string; letters: MarkdownLetters } | null = null;
  const blocksOfPart = (part: string): WordBlock[] => {
    const blocks = remembered.get(part) ?? readPart(part);
    // Set again, so the oldest entry is the one nobody asked for lately.
    remembered.delete(part);
    remembered.set(part, blocks);
    if (remembered.size > REMEMBERED_PARTS) {
      remembered.delete(remembered.keys().next().value as string);
    }
    return blocks;
  };
  return (markdown) => {
    if (last?.markdown !== markdown)
      last = { markdown, letters: lettersOf(markdown, blocksOfPart) };
    return last.letters;
  };
}

function lettersOf(markdown: string, blocksOfPart: (part: string) => WordBlock[]): MarkdownLetters {
  const source = holdReferences(markdown.replace(/\r\n/g, " \n"));
  const blocks: MarkdownLetters["blocks"][number][] = [];
  let text = "";
  let end = 0;
  const add = (from: number, block: WordBlock) => {
    if (blocks.length > 0) text += "\n";
    blocks.push({ at: text.length, from, block });
    text += block.letters;
  };
  const front = FRONT_MATTER.exec(source)?.[0];
  if (front) {
    const ends = Array.from({ length: front.length + 1 }, (_, i) => i);
    add(0, { letters: front, start: 0, ends, ...IN_ONE });
    end = front.length;
  }
  for (const part of splitMarkdown(source.slice(end))) {
    const from = source.indexOf(part, end);
    for (const block of emptyBlocks(source, end, from, blocks.length === 0)) add(0, block);
    for (const block of blocksOfPart(part)) add(from, block);
    end = from + part.length;
  }
  return { text, blocks };
}

/** The last entry that `isBefore` holds for. */
export function lastWhere<Entry>(
  entries: readonly Entry[],
  isBefore: (entry: Entry, index: number) => boolean,
): number {
  let low = 0;
  let high = entries.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (isBefore(entries[middle], middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Place in the source for a place between the letters. */
export function toSourcePlace({ blocks }: MarkdownLetters, letter: number): number | null {
  if (blocks.length === 0) return null;
  const { at, from, block } = blocks[lastWhere(blocks, (entry) => entry.at <= letter)];
  return from + block.ends[Math.min(letter - at, block.letters.length)];
}

/** Place between the letters for a place in the source. One inside of marks goes to their edge. */
export function toLetterPlace(
  { blocks }: MarkdownLetters,
  source: string,
  index: number,
): number | null {
  if (blocks.length === 0) return null;
  const endOf = (i: number) => blocks[i].from + (blocks[i].block.ends.at(-1) ?? 0);
  // A block begins with the marks of its line, or right behind the cell before it.
  const startOf = (i: number) => {
    const { from, block } = blocks[i];
    const line = lineStartOf(source, from + block.start);
    return i === 0 ? line : Math.max(line, endOf(i - 1) + 1);
  };
  const found = lastWhere(blocks, (_, i) => startOf(i) <= index);
  const { at, from, block } = blocks[found];
  const isBelow = block.closedEnd !== undefined && index > from + block.closedEnd;
  if (isBelow && found + 1 < blocks.length) return blocks[found + 1].at;
  return at + lastWhere(block.ends, (end) => from + end <= index);
}
