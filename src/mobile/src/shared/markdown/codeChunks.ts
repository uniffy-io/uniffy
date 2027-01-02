import type { CodeRun } from "@shared/markdown/codeColors";

/** Lines that are laid out together. New code at the end costs the layout of its own ones only. */
const LINES = 24;

/** Cuts colored code into pieces of whole lines, without the line break between two pieces. */
export function codeChunks(runs: readonly CodeRun[], lines = LINES): CodeRun[][] {
  const chunks: CodeRun[][] = [[]];
  let full = 0;
  for (const { text, hue } of runs) {
    let start = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) {
      if (++full < lines) continue;
      if (at > start) chunks[chunks.length - 1].push({ text: text.slice(start, at), hue });
      chunks.push([]);
      start = at + 1;
      full = 0;
    }
    if (start < text.length) chunks[chunks.length - 1].push({ text: text.slice(start), hue });
  }
  return chunks;
}

export function sameRuns(a: readonly CodeRun[], b: readonly CodeRun[]): boolean {
  return (
    a.length === b.length && a.every((run, i) => run.text === b[i].text && run.hue === b[i].hue)
  );
}
