import type { WordMark } from "@shared/markdown/wordMarks";
import { carryIndex } from "@shared/realtime/carryIndex";
import {
  lastWhere,
  THING,
  toLetterPlace,
  type MarkdownLetters,
} from "@shared/realtime/markdownLetters";

/**
 * The words a comment belongs to, as the web editor stores them. `from` and `to` are places in its
 * document, where each letter and each begin and end of a node counts as one.
 */
export type CommentAnchor = { from: number; to: number; text: string };

type Range = { start: number; end: number };
type LetterBlock = MarkdownLetters["blocks"][number]["block"];

/** Stands for a letter of the source that the web editor does not have. */
const GONE = "\uE004";
const BLANK = /[\s\uE004]/;
const BLANK_OR_THING = /[\s\uE004\uFFFC]/;
const WORDS = /[^\s\uE004\uFFFC]+/g;
const NO_WORD = /[\s\uE004\uFFFC]+/g;

/** How many letters in front of a place in a block the web editor does not have. */
function goneBefore({ drawn = [] }: LetterBlock, offset: number): number {
  return drawn.reduce((sum, { at, length, isThing }) => {
    const gone = Math.max(0, Math.min(offset - at, length));
    return sum + (isThing && gone === length ? length - 1 : gone);
  }, 0);
}

/** Where the letters of each block begin in the web editor. */
function webStarts({ blocks }: MarkdownLetters): number[] {
  let next = 0;
  return blocks.map(({ block }) => {
    const start = next + block.opens;
    const { length } = block.letters;
    next = start + length - goneBefore(block, length) + block.closes;
    return start;
  });
}

function toWebPlace({ blocks }: MarkdownLetters, starts: readonly number[], letter: number) {
  const i = lastWhere(blocks, ({ at }) => at <= letter);
  const { at, block } = blocks[i];
  const offset = Math.min(letter - at, block.letters.length);
  return starts[i] + offset - goneBefore(block, offset);
}

function fromWebPlace({ blocks }: MarkdownLetters, starts: readonly number[], place: number) {
  const i = lastWhere(starts, (start) => start <= place);
  const { at, block } = blocks[i];
  const offset = (block.drawn ?? []).reduce(
    (moved, part) => (moved > part.at ? moved + part.length - (part.isThing ? 1 : 0) : moved),
    Math.max(0, place - starts[i]),
  );
  return at + Math.min(offset, block.letters.length);
}

/** The letters as the web editor has them, each at the place it has in the source. */
function webLetters({ text, blocks }: MarkdownLetters): string {
  let letters = "";
  let last = 0;
  for (const { at, block } of blocks) {
    for (const { at: inner, length, isThing } of block.drawn ?? []) {
      letters += text.slice(last, at + inner);
      letters += isThing ? GONE.repeat(length - 1) + THING : GONE.repeat(length);
      last = at + inner + length;
    }
  }
  return letters + text.slice(last);
}

/**
 * A text and its words alone. The web editor, the source and the page differ in their spaces and in
 * what is no word, and in nothing else.
 */
type Text = { letters: string; words: string; runs: readonly { at: number; before: number }[] };

function readText(letters: string): Text {
  let before = 0;
  const runs = Array.from(letters.matchAll(WORDS), ({ 0: run, index }) => {
    const start = before;
    before += run.length;
    return { at: index, before: start };
  });
  return { letters, words: letters.replace(NO_WORD, ""), runs };
}

/** How many letters of words stand in front of a place. */
function countBefore({ words, runs }: Text, place: number): number {
  if (runs.length === 0 || runs[0].at >= place) return 0;
  const i = lastWhere(runs, ({ at }) => at < place);
  const end = runs[i + 1]?.before ?? words.length;
  return Math.min(end, runs[i].before + place - runs[i].at);
}

/** Where a letter of the words stands in the text. */
function placeOf({ runs }: Text, index: number): number {
  const run = runs[lastWhere(runs, ({ before }) => before <= index)];
  return run.at + index - run.before;
}

/** Where these words begin among the words of a text, as close to a place as possible. */
function nearest({ words: all }: Text, words: string, near: number): number | null {
  let found: number | null = null;
  for (let at = all.indexOf(words); at >= 0; at = all.indexOf(words, at + 1)) {
    if (found !== null && Math.abs(found - near) <= Math.abs(at - near)) break;
    found = at;
  }
  return found;
}

/** Mentions, pictures and formulas right in front of some words and right behind them. */
type Around = { before: number; after: number };

const NOTHING: Around = { before: 0, after: 0 };
const thingsIn = (letters: string) => letters.split(THING).length - 1;

function thingsAround(text: Text, { start, end }: Range, first: number, last: number): Around {
  return {
    before: thingsIn(text.letters.slice(start, placeOf(text, first))),
    after: thingsIn(text.letters.slice(placeOf(text, last - 1) + 1, end)),
  };
}

/** Moves an end of a range over what is no word, until it took a number of things along. */
function overThings(letters: string, edge: number, step: 1 | -1, count: number): number {
  let place = edge;
  let left = count;
  for (let at = edge; left > 0; at += step) {
    const letter = letters[step > 0 ? at : at - 1] ?? "";
    if (!BLANK_OR_THING.test(letter)) break;
    if (letter !== THING) continue;
    place = at + step;
    left -= 1;
  }
  return place;
}

function rangeOf(text: Text, first: number, length: number, { before, after }: Around): Range {
  return {
    start: overThings(text.letters, placeOf(text, first), -1, before),
    end: overThings(text.letters, placeOf(text, first + length - 1) + 1, 1, after),
  };
}

/** An anchor for the words between two letters. Null when there are none. */
function anchorAt(source: MarkdownLetters, letters: string, range: Range): CommentAnchor | null {
  let { start, end } = range;
  while (start < end && BLANK.test(letters[start])) start += 1;
  while (end > start && BLANK.test(letters[end - 1])) end -= 1;
  const text = source.blocks
    .flatMap(({ at, block }) => {
      const part = letters.slice(Math.max(start, at), Math.min(end, at + block.letters.length));
      return part ? [part.replaceAll(THING, "").replaceAll(GONE, "")] : [];
    })
    .join(" ");
  if (!text.trim()) return null;
  const starts = webStarts(source);
  return { from: toWebPlace(source, starts, start), to: toWebPlace(source, starts, end), text };
}

/** For words that are selected in a source. */
export function anchorInSource(
  source: MarkdownLetters,
  markdown: string,
  { start, end }: Range,
): CommentAnchor | null {
  const from = toLetterPlace(source, markdown, start);
  const to = toLetterPlace(source, markdown, end);
  if (from === null || to === null) return null;
  return anchorAt(source, webLetters(source), { start: from, end: to });
}

/** For words of the page, which shows the end of the source or all of it. */
export function anchorOnPage(
  source: MarkdownLetters,
  page: string,
  range: Range,
): CommentAnchor | null {
  const whole = readText(webLetters(source));
  const shown = readText(page);
  const first = countBefore(shown, range.start);
  const last = countBefore(shown, range.end);
  if (first === last) return null;
  const above = whole.words.length - shown.words.length;
  const found = nearest(whole, shown.words.slice(first, last), first + above);
  if (found === null) return null;
  const around = thingsAround(shown, range, first, last);
  return anchorAt(source, whole.letters, rangeOf(whole, found, last - first, around));
}

type Commented = { id: string; anchor: CommentAnchor };
/** Where the words of a comment were the last time, among all words of the source. */
type Place = Around & {
  at: number;
  /** They are gone from there, and this many of the same words stood in the text before. */
  goneFrom?: number;
};

const countOf = (text: string, words: string) => text.split(words).length - 1;

/** The place an anchor tells. After an edit above it, that is only close to its words. */
function placeOfAnchor(
  source: MarkdownLetters,
  whole: Text,
  starts: readonly number[],
  { from, to }: CommentAnchor,
  words: string,
): Place {
  const range = {
    start: fromWebPlace(source, starts, from),
    end: fromWebPlace(source, starts, to),
  };
  const at = countBefore(whole, range.start);
  const last = countBefore(whole, range.end);
  const fits = whole.words.slice(at, last) === words;
  return { at, ...(fits ? thingsAround(whole, range, at, last) : NOTHING) };
}

/**
 * Finds the words of comments on a page again and again. It follows them through every edit, so a
 * mark never jumps to the same words somewhere else while its own ones are changed. Words that are
 * gone have no mark.
 */
export function createMarkFinder() {
  let last: { words: string; places: Map<string, Place> } = { words: "", places: new Map() };
  return (source: MarkdownLetters, page: string, comments: readonly Commented[]): WordMark[] => {
    if (source.blocks.length === 0) return [];
    const whole = readText(webLetters(source));
    const shown = readText(page);
    // The page can leave out the first lines, such as a heading that repeats the title.
    const above = whole.words.length - shown.words.length;
    const starts = webStarts(source);
    const places = new Map<string, Place>();
    const marks = comments.flatMap(({ id, anchor }) => {
      const words = anchor.text.replace(NO_WORD, "");
      if (!words) return [];
      const known = last.places.get(id);
      const place: Place = known
        ? { ...known, at: carryIndex(last.words, whole.words, known.at) }
        : placeOfAnchor(source, whole, starts, anchor, words);
      places.set(id, place);
      const isThere = whole.words.startsWith(words, place.at);
      if (isThere && place.at < above) return [];
      if (known && !isThere) {
        place.goneFrom ??= countOf(last.words, words);
        if (countOf(whole.words, words) < place.goneFrom) return [];
      }
      const found = nearest(shown, words, place.at - above);
      if (found === null) return [];
      places.set(id, { ...place, at: found + above, goneFrom: undefined });
      return [{ id, ...rangeOf(shown, found, words.length, place) }];
    });
    last = { words: whole.words, places };
    return marks;
  };
}
