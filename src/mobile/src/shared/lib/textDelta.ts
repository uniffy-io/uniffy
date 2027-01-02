import { diffStrings } from "@shared/lib/textDiff";
import { findPieces, type SourcePiece } from "@shared/mentions/pieces";

export type DeltaOp = { retain: number } | { insert: string } | { delete: number };
/** Quill-style text delta: retain, insert and delete ops over UTF-16 code units. */
export type Delta = DeltaOp[];

// Myers runs in O((N + M) * D); past this many edits a region is one replace.
const MAX_EDITS = 512;

function opLength(op: DeltaOp): number {
  if ("retain" in op) return op.retain;
  if ("delete" in op) return op.delete;
  return op.insert.length;
}

function push(out: Delta, op: DeltaOp): void {
  if (opLength(op) === 0) return;
  const last = out[out.length - 1];
  if (last) {
    if ("retain" in op && "retain" in last) {
      out[out.length - 1] = { retain: last.retain + op.retain };
      return;
    }
    if ("delete" in op && "delete" in last) {
      out[out.length - 1] = { delete: last.delete + op.delete };
      return;
    }
    if ("insert" in op && "insert" in last) {
      out[out.length - 1] = { insert: last.insert + op.insert };
      return;
    }
  }
  out.push(op);
}

function chop(out: Delta): Delta {
  const last = out[out.length - 1];
  if (last && "retain" in last) out.pop();
  return out;
}

class OpCursor {
  private index = 0;
  private offset = 0;

  constructor(private readonly ops: Delta) {}

  hasNext(): boolean {
    return this.index < this.ops.length;
  }

  peekLength(): number {
    const op = this.ops[this.index];
    return op ? opLength(op) - this.offset : Infinity;
  }

  peekType(): "retain" | "insert" | "delete" {
    const op = this.ops[this.index];
    if (!op || "retain" in op) return "retain";
    return "insert" in op ? "insert" : "delete";
  }

  next(length = Infinity): DeltaOp {
    const op = this.ops[this.index];
    if (!op) return { retain: length };
    const start = this.offset;
    const take = Math.min(length, opLength(op) - start);
    if (start + take >= opLength(op)) {
      this.index += 1;
      this.offset = 0;
    } else {
      this.offset = start + take;
    }
    if ("retain" in op) return { retain: take };
    if ("delete" in op) return { delete: take };
    return { insert: op.insert.slice(start, start + take) };
  }
}

export function applyDelta(text: string, delta: Delta): string {
  let out = "";
  let pos = 0;
  for (const op of delta) {
    if ("retain" in op) {
      out += text.slice(pos, pos + op.retain);
      pos += op.retain;
    } else if ("insert" in op) {
      out += op.insert;
    } else {
      pos += op.delete;
    }
  }
  return out + text.slice(pos);
}

/** Plain-string view of a `Y.Text` event delta; embeds carry no text and are skipped. */
export function deltaFromYjs(
  ops: readonly { insert?: unknown; retain?: number; delete?: number }[],
): Delta {
  const out: Delta = [];
  for (const op of ops) {
    if (typeof op.retain === "number") push(out, { retain: op.retain });
    else if (typeof op.delete === "number") push(out, { delete: op.delete });
    else if (typeof op.insert === "string") push(out, { insert: op.insert });
  }
  return chop(out);
}

/** One delta equal to applying `first` then `second`. */
export function composeDeltas(first: Delta, second: Delta): Delta {
  const a = new OpCursor(first);
  const b = new OpCursor(second);
  const out: Delta = [];
  while (a.hasNext() || b.hasNext()) {
    if (b.peekType() === "insert") {
      push(out, b.next());
    } else if (a.peekType() === "delete") {
      push(out, a.next());
    } else {
      const length = Math.min(a.peekLength(), b.peekLength());
      const opA = a.next(length);
      const opB = b.next(length);
      if ("retain" in opB) push(out, opA);
      else if ("delete" in opB && "retain" in opA) push(out, opB);
    }
  }
  return chop(out);
}

/**
 * Rebase `delta` onto the text produced by `against`, both starting from the
 * same text. `againstFirst` orders inserts that land on the same index.
 */
export function transformDelta(delta: Delta, against: Delta, againstFirst: boolean): Delta {
  const a = new OpCursor(against);
  const b = new OpCursor(delta);
  const out: Delta = [];
  while (a.hasNext() || b.hasNext()) {
    if (a.peekType() === "insert" && (againstFirst || b.peekType() !== "insert")) {
      push(out, { retain: opLength(a.next()) });
    } else if (b.peekType() === "insert") {
      push(out, b.next());
    } else {
      const length = Math.min(a.peekLength(), b.peekLength());
      const opA = a.next(length);
      const opB = b.next(length);
      if ("delete" in opA) continue;
      if ("delete" in opB) push(out, opB);
      else push(out, { retain: length });
    }
  }
  return chop(out);
}

/** Map an index through `delta`; `stayBefore` keeps it in front of an insert at that index. */
export function transformIndex(index: number, delta: Delta, stayBefore: boolean): number {
  let offset = 0;
  for (const op of delta) {
    if (offset > index) break;
    if ("delete" in op) {
      index -= Math.min(op.delete, index - offset);
      continue;
    }
    if ("insert" in op && (offset < index || !stayBefore)) index += op.insert.length;
    offset += opLength(op);
  }
  return index;
}

interface EditRun {
  kind: "equal" | "remove" | "add";
  count: number;
}

function addRun(runs: EditRun[], kind: EditRun["kind"], count: number): void {
  const last = runs[runs.length - 1];
  if (last && last.kind === kind) last.count += count;
  else runs.push({ kind, count });
}

function backtrack(
  trace: Int32Array[],
  depth: number,
  n: number,
  m: number,
  offset: number,
): EditRun[] {
  const reversed: EditRun[] = [];
  let x = n;
  let y = m;
  for (let d = depth; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    let equal = 0;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      equal++;
    }
    if (equal > 0) addRun(reversed, "equal", equal);
    addRun(reversed, x === prevX ? "add" : "remove", 1);
    x = prevX;
    y = prevY;
  }
  if (x > 0) addRun(reversed, "equal", x);
  const runs: EditRun[] = [];
  for (let i = reversed.length - 1; i >= 0; i--) addRun(runs, reversed[i].kind, reversed[i].count);
  return runs;
}

// Myers shortest edit script over two sequences; null once the edit budget is spent.
function myers(n: number, m: number, equal: (i: number, j: number) => boolean): EditRun[] | null {
  const max = Math.min(MAX_EDITS, n + m);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
      let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && equal(x, y)) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(trace, d, n, m, offset);
    }
  }
  return null;
}

function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function replaceOps(removed: string, added: string): Delta {
  const out: Delta = [];
  push(out, { delete: removed.length });
  push(out, { insert: added });
  return out;
}

type ChangeDiff = (removed: string, added: string) => Delta;

// Keeps the equal ends and replaces all between them, trailing retain included.
function diffEnds(removed: string, added: string, between: ChangeDiff = replaceOps): Delta {
  const trimmed = diffStrings(removed, added);
  if (!trimmed) return [{ retain: removed.length }];
  const out: Delta = [];
  push(out, { retain: trimmed.index });
  const middle = removed.slice(trimmed.index, trimmed.index + trimmed.deleteCount);
  for (const op of between(middle, trimmed.insert)) push(out, op);
  push(out, { retain: removed.length - trimmed.index - trimmed.deleteCount });
  return out;
}

// Character-level script covering all of `removed`, trailing retain included.
function diffChars(removed: string, added: string): Delta {
  return diffEnds(removed, added, (x, y) => {
    const runs =
      x.length > 0 && y.length > 0
        ? myers(x.length, y.length, (i, j) => x.charCodeAt(i) === y.charCodeAt(j))
        : null;
    if (!runs) return replaceOps(x, y);
    const out: Delta = [];
    let yi = 0;
    for (const run of runs) {
      if (run.kind === "equal") {
        push(out, { retain: run.count });
        yi += run.count;
      } else if (run.kind === "remove") {
        push(out, { delete: run.count });
      } else {
        push(out, { insert: y.slice(yi, yi + run.count) });
        yi += run.count;
      }
    }
    return out;
  });
}

// Line-level script first so a document-wide rewrite only pays character
// diffs inside the lines that changed.
function diffRegion(removed: string, added: string, diffLine: ChangeDiff): Delta {
  if (removed.length === 0 || added.length === 0) return replaceOps(removed, added);
  const a = splitLines(removed);
  const b = splitLines(added);
  const runs = a.length + b.length > 2 ? myers(a.length, b.length, (i, j) => a[i] === b[j]) : null;
  if (!runs) return diffLine(removed, added);
  const out: Delta = [];
  let ai = 0;
  let bi = 0;
  let pendingRemoved = "";
  let pendingAdded = "";
  const flushReplace = () => {
    if (pendingRemoved.length > 0 || pendingAdded.length > 0) {
      for (const op of diffLine(pendingRemoved, pendingAdded)) push(out, op);
    }
    pendingRemoved = "";
    pendingAdded = "";
  };
  for (const run of runs) {
    if (run.kind === "equal") {
      flushReplace();
      let length = 0;
      for (let i = 0; i < run.count; i++) length += a[ai + i].length;
      push(out, { retain: length });
      ai += run.count;
      bi += run.count;
    } else if (run.kind === "remove") {
      pendingRemoved += a.slice(ai, ai + run.count).join("");
      ai += run.count;
    } else {
      pendingAdded += b.slice(bi, bi + run.count).join("");
      bi += run.count;
    }
  }
  flushReplace();
  return out;
}

// Full-coverage script: its retains and deletes add up to `before.length`.
function diffOps(before: string, after: string, diffLine: ChangeDiff): Delta {
  return diffEnds(before, after, (x, y) => diffRegion(x, y, diffLine));
}

const LIST_MARK = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\[[ xX]\][ \t]+)?/;

/** Pairs lines by `same`, each pair through `diffPair` and the rest through `diffRest`. */
function diffLines(
  removed: readonly string[],
  added: readonly string[],
  same: (a: string, b: string) => boolean,
  diffPair: ChangeDiff,
  diffRest: (removed: readonly string[], added: readonly string[]) => Delta,
): Delta {
  const runs = myers(removed.length, added.length, (i, j) => same(removed[i], added[j]));
  if (!runs) return diffRest(removed, added);
  const out: Delta = [];
  const rest: { removed: string[]; added: string[] } = { removed: [], added: [] };
  const flush = () => {
    if (rest.removed.length + rest.added.length === 0) return;
    for (const op of diffRest(rest.removed, rest.added)) push(out, op);
    rest.removed = [];
    rest.added = [];
  };
  let i = 0;
  let j = 0;
  for (const { kind, count } of runs) {
    if (kind === "remove") {
      rest.removed.push(...removed.slice(i, i + count));
      i += count;
    } else if (kind === "add") {
      rest.added.push(...added.slice(j, j + count));
      j += count;
    } else {
      flush();
      for (let k = 0; k < count; k++) {
        for (const op of diffPair(removed[i + k], added[j + k])) push(out, op);
      }
      i += count;
      j += count;
    }
  }
  flush();
  return out;
}

/** How many letters a delta takes out and puts in. */
export function sizeOf(delta: Delta): number {
  return delta.reduce((size, op) => ("retain" in op ? size : size + opLength(op)), 0);
}

/** A line of a list that got another number or place is still the same line. */
function diffTyped(before: string, after: string): Delta {
  const oneChange = diffEnds(before, after);
  // Letters that only come or only go are the smallest change there is.
  if (sizeOf(oneChange) === Math.abs(after.length - before.length)) return oneChange;
  const sameWords = (a: string, b: string) => {
    const words = a.replace(LIST_MARK, "");
    return words.trim() !== "" && words === b.replace(LIST_MARK, "");
  };
  const byLines = diffLines(
    splitLines(before),
    splitLines(after),
    (a, b) => a === b,
    (line) => [{ retain: line.length }],
    (removed, added) =>
      diffLines(removed, added, sameWords, diffEnds, (x, y) => diffEnds(x.join(""), y.join(""))),
  );
  // Lines can pair in several ways, as empty ones do, and a paragraph that is joined with the one
  // above would move as a whole.
  return sizeOf(byLines) < sizeOf(oneChange) ? byLines : oneChange;
}

const FIRST_PRIVATE_LETTER = 0xe000;
const LAST_PRIVATE_LETTER = 0xf8ff;
const PRIVATE_LETTER = /[\uE000-\uF8FF]/g;

/** Both texts with one letter for each piece. Null when there are more kinds of pieces than letters. */
function foldPieces(
  before: string,
  after: string,
): { before: string; after: string; rawOf: Map<string, string> } | null {
  const letters = new Map<string, string>();
  const rawOf = new Map<string, string>();
  let code = FIRST_PRIVATE_LETTER;
  const fold = (source: string): string | null => {
    let folded = "";
    let at = 0;
    for (const { start, end } of findPieces(source)) {
      const raw = source.slice(start, end);
      let letter = letters.get(raw);
      if (!letter) {
        // A letter that the texts hold themselves would pass for a piece.
        do letter = String.fromCharCode(code++);
        while (before.includes(letter) || after.includes(letter));
        if (code > LAST_PRIVATE_LETTER) return null;
        letters.set(raw, letter);
        rawOf.set(letter, raw);
      }
      folded += source.slice(at, start) + letter;
      at = end;
    }
    return folded + source.slice(at);
  };
  const foldedBefore = fold(before);
  const foldedAfter = foldedBefore === null ? null : fold(after);
  if (foldedBefore === null || foldedAfter === null) return null;
  return { before: foldedBefore, after: foldedAfter, rawOf };
}

function diffPieces(before: string, after: string, diff: ChangeDiff): Delta {
  const folded = foldPieces(before, after);
  if (!folded || folded.rawOf.size === 0) return chop(diff(before, after));
  const unfold = (text: string) =>
    text.replace(PRIVATE_LETTER, (letter) => folded.rawOf.get(letter) ?? letter);
  const out: Delta = [];
  let pos = 0;
  let inserted = "";
  let deleted = "";
  let hasPiece = false;
  const close = () => {
    // What stood behind a piece stays behind the one that takes its place.
    const ops: Delta = [{ delete: deleted.length }, { insert: inserted }];
    for (const op of hasPiece ? ops.reverse() : ops) push(out, op);
    inserted = "";
    deleted = "";
    hasPiece = false;
  };
  for (const op of diff(folded.before, folded.after)) {
    if ("insert" in op) {
      const text = unfold(op.insert);
      hasPiece ||= text.length !== op.insert.length;
      inserted += text;
      continue;
    }
    const length = opLength(op);
    const text = unfold(folded.before.slice(pos, pos + length));
    pos += length;
    if ("delete" in op) {
      hasPiece ||= text.length !== length;
      deleted += text;
    } else {
      close();
      push(out, { retain: text.length });
    }
  }
  close();
  return chop(out);
}

/**
 * Minimal delta from `before` to `after` that keeps unchanged runs as
 * retains, so indices inside them survive a rewrite that touches the text
 * on both sides. A piece of the source, such as a mention, stays or goes as a whole.
 */
export function fineDiff(before: string, after: string): Delta {
  return diffPieces(before, after, (x, y) => diffOps(x, y, diffChars));
}

/**
 * Delta of what one person typed. Lines nobody touched stay, and a changed line has one
 * replaced run: letters that an old and a new word share by chance must not stay behind when
 * another person deletes the old one. A step in a numbered list changes the numbers below and no
 * word behind them.
 */
export function typedDiff(before: string, after: string): Delta {
  return diffPieces(before, after, diffTyped);
}

/** True between the first and the last letter of a piece. */
function isInsidePiece(pieces: readonly SourcePiece[], index: number): boolean {
  let low = 0;
  let high = pieces.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (index <= pieces[middle].start) high = middle - 1;
    else if (index >= pieces[middle].end) low = middle + 1;
    else return true;
  }
  return false;
}

/**
 * The same change without a cut through a piece of the source. Two mentions share most of their
 * letters, and a change inside of them would join the head of one to the tail of the other once
 * somebody else edits there too.
 */
export function keepPiecesWhole(delta: Delta, before: string, after: string): Delta {
  const pieces = findPieces(before);
  const newPieces = findPieces(after);
  let at = 0;
  let newAt = 0;
  for (const op of delta) {
    if (isInsidePiece(pieces, at) || isInsidePiece(newPieces, newAt)) {
      return fineDiff(before, after);
    }
    if (!("insert" in op)) at += opLength(op);
    if (!("delete" in op)) newAt += opLength(op);
  }
  return isInsidePiece(pieces, at) || isInsidePiece(newPieces, newAt)
    ? fineDiff(before, after)
    : delta;
}

/**
 * Split every delete-plus-insert pair of `delta` into a fine diff against the
 * text it replaced. Peers that rewrite a span as one replace still move only
 * the characters that changed.
 */
export function refineDelta(delta: Delta, before: string): Delta {
  const out: Delta = [];
  let pos = 0;
  let i = 0;
  while (i < delta.length) {
    const op = delta[i];
    if ("retain" in op) {
      push(out, op);
      pos += op.retain;
      i++;
      continue;
    }
    let deleted = 0;
    let inserted = "";
    while (i < delta.length && !("retain" in delta[i])) {
      const run = delta[i];
      if ("insert" in run) inserted += run.insert;
      else if ("delete" in run) deleted += run.delete;
      i++;
    }
    if (deleted > 0 && inserted.length > 0) {
      for (const fine of diffOps(before.slice(pos, pos + deleted), inserted, diffChars))
        push(out, fine);
    } else {
      push(out, { delete: deleted });
      push(out, { insert: inserted });
    }
    pos += deleted;
  }
  return chop(out);
}
