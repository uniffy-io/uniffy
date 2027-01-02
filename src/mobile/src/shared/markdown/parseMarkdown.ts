import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { onAuthBoundary } from "@core/auth/sessionEvents";
import { isPlain } from "@shared/markdown/isPlain";
import { headingsOf } from "@shared/markdown/markdownTree";
import { cutMarkdown, hasDefinitions, splitMarkdown } from "@shared/markdown/splitMarkdown";
import { textsInAll } from "@shared/markdown/textsIn";
import { highlightColor } from "@shared/mentions/highlight";
import {
  CONTENTS_SOURCE,
  DISPLAY_MATH_SOURCE,
  isTag,
  LABELLED_SOURCE,
  MEDIA_SOURCE,
  QUOTED_MATH_SOURCE,
} from "@shared/mentions/pieces";
import type {
  Alignment,
  Block,
  Contents,
  Heading,
  Inline,
  ListItem,
  Media,
} from "@shared/markdown/markdownTree";

/** What a single line break stands for: a space in a document, a new line in a message. */
export type LineBreaks = "space" | "line";

type Node = ReturnType<typeof fromMarkdown>["children"][number];
type Parent = Extract<Node, { children: unknown[] }>;

/** Own syntax that the parser would take apart, such as a mention in a table cell. */
type Held = {
  raw: string;
  at: number;
  node: Inline | { type: "contents"; contents: Contents } | DisplayMath;
};
type DisplayMath = { type: "display"; text: string };
type Piece = Held["node"];

type Context = {
  held: Held[];
  lineBreaks: LineBreaks;
  addresses: Map<string, string>;
};

const PARSER = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] };

// Nothing inside of a code block is own syntax.
const FENCED =
  /(?<=^|\n) {0,3}(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})[\s\S]*?(?:\n {0,3}\1[`~]*[ \t]*(?=\n|$)|$)/u;
const AFTER_LINE_MARKS = String.raw`(?<=(?:^|\n)(?:[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t])*)`;
const AFTER_QUOTE_MARKS = String.raw`(?<=(?:^|\n)[ \t]*>[ \t>]*)`;
const QUOTE_MARKS = /^[ \t]*(?:>[ \t]?)+/gm;
// Prices also stand between two dollar signs, so a formula has a sign of one, or no whole word.
export const INLINE_MATH =
  /(?<![\\$\p{L}\d])(?:\$\$([^$`\n]+)\$\$|\$((?=[^$`\n]*[\\^_={}]|(?![^$`\n]*\p{L}{2})[^$`\n]*[a-zA-Z])(?!\s)[^$`\n]+(?<!\s))\$)(?![$\p{L}\d])/u;
// Numbered groups, since Babel takes the names out of an expression.
const HELD = new RegExp(
  [
    FENCED.source,
    MEDIA_SOURCE,
    CONTENTS_SOURCE,
    LABELLED_SOURCE,
    AFTER_LINE_MARKS + DISPLAY_MATH_SOURCE,
    AFTER_QUOTE_MARKS + QUOTED_MATH_SOURCE,
    INLINE_MATH.source,
  ].join("|"),
  "gu",
);

// Private letters: no punctuation to the parser, so marks around a mention keep their meaning.
const PLACE = /\uE000(\d+)\uE001/g;

const FRONT_MATTER = /^(---|\+\+\+)\n([\s\S]*?)\n\1(?:\n|$)/;
const COMMENT = /<!--[\s\S]*?-->/;
const withoutComments = (html: string): string => html.split(COMMENT).join("");
const PICTURE_SCALE = /^<!--uniffy:image-ratio=(\d+(?:\.\d+)?)-->$/;
const LINE_TAG = /^<br\s*\/?>$/i;
const OPEN_TAG = /^<(u|mark)\b([^>]*)>$/i;
const CLOSE_TAG = /^<\/(u|mark)>$/i;

const CONTENTS_BULLETS = ["none", "disc", "dash", "number"] as const;

function contentsOf(settings = ""): Contents {
  const values = new Map(
    settings.split(/\\?\|/).map((part) => part.split("=").map((side) => side.trim())) as [
      string,
      string,
    ][],
  );
  const level = (name: string, fallback: number) => {
    const value = Math.round(Number(values.get(name)));
    return Number.isFinite(value) && values.has(name) ? Math.min(6, Math.max(1, value)) : fallback;
  };
  const [min, max] = [level("min", 1), level("max", 4)].sort((a, b) => a - b);
  return {
    min,
    max,
    bullets: CONTENTS_BULLETS.find((kind) => kind === values.get("bullets")) ?? "none",
  };
}

function pieceOf(groups: readonly (string | undefined)[]): Piece {
  const [media, url = "", title = "", contents, label, urn = "", ...formulas] = groups;
  const [display, quoted, double, single] = formulas;
  if (media === "video" || media === "audio") {
    return { type: "media", media: { kind: media, url, title: title.trim() } };
  }
  if (label !== undefined && isTag(label, urn)) return { type: "tag", name: urn };
  if (label !== undefined) {
    return { type: "mention", urn: urn.trim(), label: label.replace(/\s+/g, " ").trim() };
  }
  if (display !== undefined) return { type: "display", text: display };
  if (quoted !== undefined) {
    return { type: "display", text: quoted.replace(QUOTE_MARKS, "").trim() };
  }
  const formula = double ?? single;
  if (formula !== undefined) return { type: "math", text: formula.trim() };
  return { type: "contents", contents: contentsOf(contents) };
}

function hold(text: string): { text: string; held: Held[] } {
  const held: Held[] = [];
  let rest = "";
  let last = 0;
  for (const match of text.matchAll(HELD)) {
    const [raw, fence, ...groups] = match;
    if (fence) continue;
    rest += `${text.slice(last, match.index)}\uE000${held.length}\uE001`;
    held.push({ raw, at: match.index, node: pieceOf(groups) });
    last = match.index + raw.length;
  }
  return { text: rest + text.slice(last), held };
}

/** Where a place of the text with held pieces is in its source. */
function inSource(place: number, held: readonly Held[]): number {
  let shift = 0;
  held.forEach(({ raw, at }, i) => {
    const length = `\uE000${i}\uE001`.length;
    if (at + shift < place) shift += length - raw.length;
  });
  return place - shift;
}

/** Code and addresses keep the letters of the source. */
function rawText(text: string, { held }: Context): string {
  return text.replace(PLACE, (place, index) => held[Number(index)]?.raw ?? place);
}

function scaleOf(text: string): number | undefined {
  const scale = Number(text);
  return Number.isFinite(scale) && scale > 0 && scale !== 1 ? scale : undefined;
}

function pictureOf(url: string, alt: string, caption: string, context: Context): Media {
  // Older documents hold the size of a picture in place of its description.
  const description = Number.isFinite(Number(alt)) ? "" : rawText(alt, context);
  const words = rawText(caption, context);
  return {
    kind: "picture",
    url: rawText(url, context),
    title: words || description,
    ...(words ? { caption: words } : null),
    ...(scaleOf(alt) ? { scale: scaleOf(alt) } : null),
  };
}

function textPieces(text: string, context: Context): Piece[] {
  const pieces: Piece[] = [];
  text.split(PLACE).forEach((part, i) => {
    if (i % 2 === 1) {
      const held = context.held[Number(part)];
      if (held) pieces.push(held.node);
      return;
    }
    part.split("\n").forEach((line, row) => {
      if (row > 0) {
        pieces.push(
          context.lineBreaks === "line" ? { type: "break" } : { type: "text", text: " " },
        );
      }
      if (line) pieces.push({ type: "text", text: line });
    });
  });
  return pieces;
}

/** Words of one look become one text again. */
function joinTexts(pieces: readonly Piece[]): Piece[] {
  const joined: Piece[] = [];
  for (const piece of pieces) {
    const last = joined.at(-1);
    if (piece.type === "text" && last?.type === "text") {
      joined[joined.length - 1] = { type: "text", text: last.text + piece.text };
    } else joined.push(piece);
  }
  return joined;
}

function isInline(piece: Piece): piece is Inline {
  return piece.type !== "contents" && piece.type !== "display";
}

/** For places that hold words only: a cell, a heading, a word in bold. */
function wordsOf(nodes: readonly Node[], context: Context): Inline[] {
  return piecesOf(nodes, context).flatMap((piece) => {
    if (isInline(piece)) return [piece];
    return piece.type === "display" ? [{ type: "math" as const, text: piece.text }] : [];
  });
}

type OpenTag = { name: string; raw: string; color: string; pieces: Piece[] };

/** The words of a text, with the HTML pairs for underline and highlight as own marks. */
function piecesOf(nodes: readonly Node[], context: Context): Piece[] {
  const root: Piece[] = [];
  const open: OpenTag[] = [];
  const add = (...pieces: Piece[]) => (open.at(-1)?.pieces ?? root).push(...pieces);
  const giveUp = () => {
    const tag = open.pop();
    if (tag) add({ type: "text", text: tag.raw }, ...tag.pieces);
  };

  for (const node of nodes) {
    if (node.type !== "html") {
      add(...pieceOfNode(node, context));
      continue;
    }
    const scale = PICTURE_SCALE.exec(node.value)?.[1];
    const siblings = open.at(-1)?.pieces ?? root;
    const before = siblings.at(-1);
    if (scale && before?.type === "media" && before.media.kind === "picture") {
      const media = { ...before.media, scale: scaleOf(scale) };
      siblings[siblings.length - 1] = { type: "media", media };
      continue;
    }
    const html = withoutComments(rawText(node.value, context));
    const start = OPEN_TAG.exec(html);
    const end = CLOSE_TAG.exec(html)?.[1].toLowerCase();
    if (start) {
      const color = highlightColor(start[2]);
      open.push({ name: start[1].toLowerCase(), raw: html, color, pieces: [] });
    } else if (end && open.some((tag) => tag.name === end)) {
      while (open.at(-1)?.name !== end) giveUp();
      const tag = open.pop() as OpenTag;
      const children = joinTexts(tag.pieces).filter(isInline);
      add(
        end === "u"
          ? { type: "underline", children }
          : { type: "highlight", color: tag.color, children },
      );
    } else if (LINE_TAG.test(html)) {
      add({ type: "break" });
    } else if (html) {
      add({ type: "text", text: html });
    }
  }
  while (open.length > 0) giveUp();
  return joinTexts(root);
}

function pieceOfNode(node: Node, context: Context): Piece[] {
  switch (node.type) {
    case "text":
      return textPieces(node.value, context);
    case "break":
      return [{ type: "break" }];
    case "strong":
    case "emphasis":
      return [{ type: node.type, children: wordsOf(node.children, context) }];
    case "delete":
      return [{ type: "strike", children: wordsOf(node.children, context) }];
    case "inlineCode":
      return [{ type: "code", text: rawText(node.value, context) }];
    case "link":
      return [
        {
          type: "link",
          url: rawText(node.url, context),
          children: wordsOf(node.children, context),
        },
      ];
    case "linkReference":
      return [
        {
          type: "link",
          url: context.addresses.get(node.identifier) ?? "",
          children: wordsOf(node.children, context),
        },
      ];
    case "image":
      return [
        { type: "media", media: pictureOf(node.url, node.alt ?? "", node.title ?? "", context) },
      ];
    case "imageReference": {
      const url = context.addresses.get(node.identifier) ?? "";
      return [{ type: "media", media: pictureOf(url, node.alt ?? "", "", context) }];
    }
    case "footnoteReference":
      return [{ type: "footnote", label: node.label ?? node.identifier }];
    default:
      return [];
  }
}

/** The words without the space and the line breaks around them. */
export function trimWords(words: readonly Inline[]): Inline[] {
  const blank = (word: Inline) =>
    word.type === "break" || (word.type === "text" && !word.text.trim());
  const from = words.findIndex((word) => !blank(word));
  if (from < 0) return [];
  const trimmed = words.slice(from, words.findLastIndex((word) => !blank(word)) + 1);
  const first = trimmed[0];
  if (first.type === "text") trimmed[0] = { ...first, text: first.text.trimStart() };
  const last = trimmed[trimmed.length - 1];
  if (last.type === "text") {
    trimmed[trimmed.length - 1] = { ...last, text: last.text.trimEnd() };
  }
  return trimmed;
}

/** A picture, a formula or the contents never stand inside of a sentence, they end it. */
function paragraphBlocks(pieces: readonly Piece[]): Block[] {
  const blocks: Block[] = [];
  let words: Inline[] = [];
  const endSentence = () => {
    const children = trimWords(words);
    if (children.length === 1 && children[0].type === "math") blocks.push(children[0]);
    else if (children.length > 0) blocks.push({ type: "paragraph", children });
    words = [];
  };
  for (const piece of pieces) {
    if (isInline(piece) && piece.type !== "media") {
      words.push(piece);
      continue;
    }
    endSentence();
    if (piece.type === "media") blocks.push({ type: "media", media: piece.media });
    else if (piece.type === "display") blocks.push({ type: "math", text: piece.text });
    else blocks.push(piece);
  }
  endSentence();
  return blocks;
}

const brokenLines = (lines: readonly string[]): Inline[] =>
  lines.flatMap((text, i): Inline[] =>
    i > 0 ? [{ type: "break" }, { type: "text", text }] : [{ type: "text", text }],
  );

function htmlBlocks(html: string): Block[] {
  const lines = withoutComments(html)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  if (lines.every((line) => LINE_TAG.test(line))) return [{ type: "space" }];
  return [{ type: "paragraph", children: brokenLines(lines) }];
}

function blocksOf(nodes: readonly Node[], context: Context): Block[] {
  return nodes.flatMap((node): Block[] => {
    switch (node.type) {
      case "paragraph":
        return paragraphBlocks(piecesOf(node.children, context));
      case "heading":
        return [{ type: "heading", level: node.depth, children: wordsOf(node.children, context) }];
      case "blockquote":
        return [{ type: "quote", children: blocksOf(node.children, context) }];
      case "list":
        return [
          {
            type: "list",
            start: node.ordered ? (node.start ?? 1) : null,
            loose: node.spread ?? false,
            items: node.children.map((item): ListItem => ({
              checked: item.checked ?? null,
              loose: item.spread ?? false,
              children: blocksOf(item.children, context),
            })),
          },
        ];
      case "code": {
        const language = rawText(node.lang ?? "", context);
        const text = rawText(node.value, context);
        // The web editor draws such a block, and writes it with dollar signs.
        if (language.toLowerCase() === "latex") return [{ type: "math", text }];
        return [{ type: "code", language, text }];
      }
      case "table": {
        const columns = node.children[0]?.children.length ?? 0;
        return [
          {
            type: "table",
            alignments: Array.from(
              { length: columns },
              (_, i): Alignment => node.align?.[i] ?? "left",
            ),
            rows: node.children.map((row) =>
              Array.from({ length: columns }, (_, i) =>
                wordsOf(row.children[i]?.children ?? [], context),
              ),
            ),
          },
        ];
      }
      case "thematicBreak":
        return [{ type: "rule" }];
      case "html":
        return htmlBlocks(rawText(node.value, context));
      default:
        return [];
    }
  });
}

function descendants(nodes: readonly Node[]): Node[] {
  return nodes.flatMap((node) =>
    "children" in node ? [node, ...descendants((node as Parent).children as Node[])] : [node],
  );
}

// Shows nothing and ends every list, so parts that did not follow each other stay apart.
const BETWEEN_PARTS = "\n\n<!-- -->\n\n";

/** One run of the parser reads many parts, since its start alone costs more than a short part. */
function parseParts(sources: readonly string[], lineBreaks: LineBreaks): Block[][] {
  const parts = sources.map(hold);
  const { children } = fromMarkdown(parts.map(({ text }) => text).join(BETWEEN_PARTS), PARSER);
  const addresses: Context["addresses"] = new Map();
  let next = 0;
  let end = 0;
  const read = parts.map(({ text, held }, i) => {
    end += text.length;
    const first = next;
    while (next < children.length && (children[next].position?.start.offset ?? 0) < end) next++;
    const nodes = children.slice(first, next);
    // The line between two parts.
    if (i < parts.length - 1) next++;
    end += BETWEEN_PARTS.length;
    const all = sources[i].includes("]:") ? descendants(nodes) : [];
    return { nodes, all, context: { held, lineBreaks, addresses } };
  });
  for (const { all, context } of read) {
    for (const node of all) {
      if (node.type === "definition" && !addresses.has(node.identifier)) {
        addresses.set(node.identifier, rawText(node.url, context));
      }
    }
  }
  return read.map(({ nodes, all, context }) => {
    const blocks = blocksOf(nodes, context);
    const notes = all.flatMap((node) =>
      node.type === "footnoteDefinition"
        ? [{ label: node.label ?? node.identifier, children: blocksOf(node.children, context) }]
        : [],
    );
    return notes.length > 0 ? [...blocks, { type: "footnotes", notes }] : blocks;
  });
}

function plainParagraph(source: string, lineBreaks: LineBreaks): Block[] {
  const lines = source.split("\n");
  const children: Inline[] =
    lineBreaks === "line" ? brokenLines(lines) : [{ type: "text", text: lines.join(" ") }];
  return [{ type: "paragraph", children }];
}

/** A text whose links and footnotes are explained somewhere else in it, so it is read as a whole. */
function parseLinked(source: string, lineBreaks: LineBreaks): Block[] {
  const parts = cutMarkdown(source);
  const read = parseParts(
    parts.filter((part) => !isPlain(part)),
    lineBreaks,
  );
  let next = 0;
  const blocks = parts.flatMap((part) =>
    isPlain(part) ? plainParagraph(part, lineBreaks) : read[next++],
  );
  const notes = blocks.flatMap((block) => (block.type === "footnotes" ? block.notes : []));
  if (notes.length === 0) return blocks;
  return [...blocks.filter(({ type }) => type !== "footnotes"), { type: "footnotes", notes }];
}

const REMEMBERED_PARTS = 800;
const READ_TOGETHER = 24;
const remembered = new Map<string, Block[]>();
let room = REMEMBERED_PARTS;
onAuthBoundary(() => {
  remembered.clear();
  room = REMEMBERED_PARTS;
});

/** The blocks of parts of one text, in their order in it. */
function readParts(parts: readonly string[], lineBreaks: LineBreaks): Block[] {
  const keyOf = (part: string) => `${lineBreaks}:${part}`;
  const read = new Map<string, Block[]>();
  const missing: string[] = [];
  for (const part of new Set(parts)) {
    if (remembered.has(keyOf(part))) continue;
    if (isPlain(part)) read.set(part, plainParagraph(part, lineBreaks));
    else if (hasDefinitions(part)) read.set(part, parseLinked(part, lineBreaks));
    else missing.push(part);
  }
  for (let i = 0; i < missing.length; i += READ_TOGETHER) {
    const together = missing.slice(i, i + READ_TOGETHER);
    parseParts(together, lineBreaks).forEach((blocks, at) => read.set(together[at], blocks));
  }
  const blocks = parts.flatMap((part) => {
    const key = keyOf(part);
    const own = remembered.get(key) ?? read.get(part) ?? [];
    // Set again, so the oldest entry is the one nobody asked for lately.
    remembered.delete(key);
    remembered.set(key, own);
    return own;
  });
  for (const key of remembered.keys()) {
    if (remembered.size <= room) break;
    remembered.delete(key);
  }
  return blocks;
}

function cutText(source: string, lineBreaks: LineBreaks): { front: Block[]; parts: string[] } {
  const text = source.replace(/\r\n?/g, "\n");
  const front = lineBreaks === "space" ? FRONT_MATTER.exec(text) : null;
  const parts = splitMarkdown(front ? text.slice(front[0].length) : text);
  // A text with more parts than are remembered would be parsed again at each look.
  room = Math.max(room, parts.length + REMEMBERED_PARTS);
  return { front: front ? [{ type: "code", language: "", text: front[2] }] : [], parts };
}

/**
 * Reads a long text from its start and no further than it is asked to. The answer has the blocks
 * with at least `texts` texts, see `textsIn`, and tells whether that is the whole text.
 */
export function createMarkdownReader(
  source: string,
  lineBreaks: LineBreaks,
): (texts: number) => { blocks: Block[]; isWhole: boolean } {
  const { front, parts } = cutText(source, lineBreaks);
  let blocks = front;
  let count = textsInAll(front);
  let next = 0;
  return (texts) => {
    while (next < parts.length && count < texts) {
      const end = Math.min(parts.length, next + texts - count);
      const more = readParts(parts.slice(next, end), lineBreaks);
      blocks = [...blocks, ...more];
      count += textsInAll(more);
      next = end;
    }
    return { blocks, isWhole: next === parts.length };
  };
}

/** The blocks of a text. An unchanged part gives the same objects as the last time. */
export function parseMarkdown(source: string, lineBreaks: LineBreaks): Block[] {
  return createMarkdownReader(source, lineBreaks)(Infinity).blocks;
}

const MAY_HOLD_HEADING = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$)/m;

/** The outline of a document, without a look at the parts that hold no heading. */
export function readHeadings(source: string): Heading[] {
  const { parts } = cutText(source, "space");
  return headingsOf(
    readParts(
      parts.filter((part) => MAY_HOLD_HEADING.test(part)),
      "space",
    ),
  );
}

/** The boxes of a list item and of all that stands in it, each at the letter between its brackets. */
function boxesOf(nodes: readonly Node[], text: string): number[] {
  return nodes.flatMap((node) => {
    if (node.type === "footnoteDefinition" || !("children" in node)) return [];
    const inner = boxesOf((node as Parent).children as Node[], text);
    if (node.type !== "listItem" || typeof node.checked !== "boolean") return inner;
    // Nothing but the mark of the item stands before its box.
    return [text.indexOf("[", node.position?.start.offset) + 1, ...inner];
  });
}

/** Every box of a document in reading order, as the place of the letter that ticks it. */
export function boxPlaces(source: string): number[] {
  const places: number[] = [];
  // A line break of two letters is one to the parser.
  const isTwo = source.includes("\r\n");
  const text = source.replace(/\r\n?/g, "\n");
  let at = FRONT_MATTER.exec(text)?.[0].length ?? 0;
  for (const part of splitMarkdown(text.slice(at))) {
    const start = text.indexOf(part, at);
    at = start + part.length;
    if (!/\[[ \txX\n]\]/.test(part)) continue;
    const { text: held, held: pieces } = hold(part);
    const { children } = fromMarkdown(held, PARSER);
    const notes = descendants(children).filter((node) => node.type === "footnoteDefinition");
    const found = [children, ...notes.map((note) => (note as Parent).children as Node[])];
    for (const nodes of found) {
      for (const place of boxesOf(nodes, held)) places.push(start + inSource(place, pieces));
    }
  }
  return isTwo ? places.map((place) => withReturns(source, place)) : places;
}

function withReturns(source: string, place: number): number {
  let index = 0;
  for (let left = place; left > 0; left -= 1) {
    index += source.startsWith("\r\n", index) ? 2 : 1;
  }
  return index;
}
