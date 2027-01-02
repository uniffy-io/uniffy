import type { Inline } from "@shared/markdown/markdownTree";
import { mediaName } from "@shared/markdown/markdownTree";

/** Space the text of a column needs: on one line, and broken into its words. */
export type ColumnNeed = { line: number; word: number };

type Run = { text: string; bold: boolean; mono: boolean };

const NARROW = /[\siljtfrI.,;:!|'"()[\]/\\-]/;
const WIDE = /[mwMWшщжюфмШЩЖЮФМ@%&]/;
const CAPITAL = /\p{Lu}/u;
const FULL =
  /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u;
const BOLD_FACTOR = 1.06;
// The text is measured by rules and not by the system, so a word gets a little more than it needs.
const MARGIN = 1.06;
// A longer word, mostly an address, breaks instead of pushing the other columns away.
const LONGEST_WORD = 160;
// A table that scrolls anyway needs no cell as narrow as its longest word.
const COMFORTABLE = 200;

function letterWidth(letter: string, { bold, mono }: Run): number {
  if (mono) return 0.6;
  let width = 0.55;
  if (FULL.test(letter)) width = 1.05;
  else if (NARROW.test(letter)) width = 0.32;
  else if (WIDE.test(letter)) width = 0.86;
  else if (CAPITAL.test(letter)) width = 0.68;
  return bold ? width * BOLD_FACTOR : width;
}

function runsOf(nodes: readonly Inline[], bold: boolean): Run[] {
  return nodes.flatMap((node): Run[] => {
    switch (node.type) {
      case "text":
        return [{ text: node.text, bold, mono: false }];
      case "code":
      case "math":
        return [{ text: node.text, bold: false, mono: true }];
      case "break":
        return [{ text: "\n", bold, mono: false }];
      case "mention":
        return [{ text: `@${node.label}`, bold: true, mono: false }];
      case "tag":
        return [{ text: `#${node.name}`, bold: true, mono: false }];
      case "footnote":
        return [{ text: `[${node.label}]`, bold, mono: false }];
      case "media":
        return [{ text: mediaName(node.media), bold, mono: false }];
      default:
        return runsOf(node.children, bold || node.type === "strong");
    }
  });
}

function needOf(cell: readonly Inline[], fontSize: number, bold: boolean): ColumnNeed {
  const need = { line: 0, word: 0 };
  let line = 0;
  let word = 0;
  for (const run of runsOf(cell, bold)) {
    for (const letter of run.text) {
      if (letter === "\n") {
        line = 0;
        word = 0;
        continue;
      }
      const width = letterWidth(letter, run) * fontSize * MARGIN;
      line += width;
      word = letter === " " ? 0 : word + width;
      need.line = Math.max(need.line, line);
      need.word = Math.max(need.word, word);
    }
  }
  return need;
}

export function columnNeeds(
  rows: readonly (readonly (readonly Inline[])[])[],
  fontSize: number,
): ColumnNeed[] {
  return (rows[0] ?? []).map((_, column) => {
    const needs = rows.map((row, i) => needOf(row[column] ?? [], fontSize, i === 0));
    const line = Math.ceil(Math.max(...needs.map((need) => need.line)));
    const word = Math.ceil(Math.max(...needs.map((need) => need.word)));
    return { line, word: Math.min(word, LONGEST_WORD, line) };
  });
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Widths of the columns in `room`, each with `padding` around its text. Room that is left is
 * shared. When it is short, the widest columns wrap first, down to their longest word. Only then
 * the table is wider than its room.
 */
export function columnWidths(
  needs: readonly ColumnNeed[],
  room: number,
  padding: number,
): number[] {
  const lines = needs.map((need) => need.line + padding);
  const words = needs.map((need) => need.word + padding);
  const wanted = sum(lines);
  if (wanted <= room) return lines.map((width) => (width * room) / wanted);
  if (sum(words) > room) {
    return lines.map((width, i) => Math.max(words[i], Math.min(width, COMFORTABLE)));
  }
  const capped = (cap: number) => lines.map((width, i) => Math.max(words[i], Math.min(width, cap)));
  let low = 0;
  let high = room;
  for (let step = 0; step < 24; step++) {
    const middle = (low + high) / 2;
    if (sum(capped(middle)) <= room) low = middle;
    else high = middle;
  }
  return capped(low);
}
