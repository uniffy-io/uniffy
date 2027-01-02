import { AppState } from "react-native";
import type * as Y from "yjs";
import type { YTextEvent } from "yjs";
import {
  getMarkdownYText,
  MARKDOWN_MIRROR_FIELD,
  MIRROR_ACTIVE_KEY,
} from "@shared/realtime/markdownFields";
import { lineStartOf } from "@shared/lib/lineStart";
import { diffStrings, type TextDelta } from "@shared/lib/textDiff";
import {
  applyDelta,
  composeDeltas,
  deltaFromYjs,
  fineDiff,
  keepPiecesWhole,
  refineDelta,
  sizeOf,
  transformDelta,
  transformIndex,
  typedDiff,
  type Delta,
} from "@shared/lib/textDelta";

export const PUSH_DEBOUNCE_MS = 120;
// Remote merges render continuously; the window only coalesces bursts so the
// input is not rebuilt per keystroke of a fast-typing peer.
export const APPLY_COALESCE_MS = 200;
// Rebuilding the controlled TextInput while the local user is mid-typing drops
// the keystrokes that sit between the native event and the JS rebuild - there
// is no delta API, every apply replaces the whole native buffer. Hold applies
// until this much silence; blur and teardown still force-apply.
export const TYPING_IDLE_MS = 900;
export const COMPOSITION_RECHECK_MS = 300;
// A new line and a space at the end of a line go out with the next word. A web editor takes them away
// again, in one replace from where its own person writes, and a word that is typed meanwhile would
// land there.
export const WORDS_WAIT_MS = 2_500;

export interface TextBindingCallbacks {
  getLocalCanonical: () => string;
  getLoadedCanonical: () => string | null;
  /**
   * Rebuild the visible input from the merged doc text. `mapIndex` carries an
   * index of the previous local text to its place in `canonical`.
   */
  applyRemote: (canonical: string, mapIndex: (index: number) => number) => void;
  /** The IME still owns an uncommitted word; a rebuild now would split it. */
  isComposing?: () => boolean;
}

export interface TextBindingOptions {
  ydoc: Y.Doc;
  /** Origin tag of this session's transactions; remote events are everything else. */
  origin: unknown;
  whenSynced: Promise<void>;
  callbacks: TextBindingCallbacks;
  onLive: (localPreserved: boolean) => void;
}

export interface TextBinding {
  getInputBase: () => string | null;
  /** The text of the document. Null until the first sync. */
  getText: () => string | null;
  /** `from` is the text it was before, where the caller knows that. */
  schedule: (canonical: string, from?: string) => void;
  flush: () => void;
  /** Commit a deferred remote merge now, bypassing the typing and composition gates. */
  applyNow: () => void;
  /**
   * An edit that is not typed, such as a tick. `find` looks for its place in the newest text, with
   * all that others wrote. False when it finds none.
   */
  change: (find: (text: string) => TextDelta | null) => boolean;
  dispose: () => void;
}

/** So many rebuilds can pass while a key is on its way from a busy phone. */
const MOST_EARLIER = 3;

/** A text the native input may be based on, with the remote changes it has not seen. */
export interface PushBase {
  text: string;
  pending: Delta;
}

const INDENT = String.raw`(?:[ \t]|>)*`;
const MARK = String.raw`${INDENT}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?`;
const BARE_MARK = new RegExp(String.raw`(?:^|\n)${MARK}$`);
const NO_WORDS = new RegExp(String.raw`^(?:${MARK}|${INDENT})[ \t]*$`);

const lettersOf = (text: string) => text.replace(/[^\p{L}]/gu, "");

/** Room that a key made for words, as a place in the text. `before` is what can go out without it. */
type Room = { start: number; end: number; before: string; hasWords: boolean };

/** Enter, with all that follows from it, a line that has only its mark yet, or a space at the end of one. */
function roomFor(from: string, to: string): Room | null {
  const change = diffStrings(from, to);
  if (!change) return null;
  const { index, deleteCount, insert } = change;
  const end = index + insert.length;
  const taken = from.slice(index, index + deleteCount);
  if (insert.includes("\n") && lettersOf(taken) === lettersOf(insert)) {
    return { start: index, end, before: from, hasWords: false };
  }
  if (end < to.length && to[end] !== "\n") return null;
  const line = to.slice(lineStartOf(to, end), end);
  const isKey = insert !== "" || deleteCount === 1;
  if (isKey && (NO_WORDS.test(line) || (!insert.trim() && /[ \t]$/.test(line)))) {
    return { start: index, end, before: from, hasWords: false };
  }
  const space = /[ \t]*$/.exec(insert)?.[0];
  if (!space) return null;
  const start = end - space.length;
  const before = to.slice(0, start) + to.slice(end);
  return { start, end, before, hasWords: true };
}

/**
 * A web editor writes an empty list item without the space behind its mark. Words that were typed
 * behind that space bring it back. Null when it is still there.
 */
function withSpace(typedIn: string, local: Delta, docText: string, delta: Delta): Delta | null {
  const [from, typed] = local;
  const [to, insert, ...rest] = delta;
  if (!(from && typed && to && insert)) return null;
  if (!("retain" in from && "insert" in typed && "retain" in to && "insert" in insert)) return null;
  const isLost =
    /[ \t]/.test(typedIn[from.retain - 1]) &&
    /^\S/.test(insert.insert) &&
    BARE_MARK.test(docText.slice(0, to.retain));
  return isLost ? [to, { insert: ` ${insert.insert}` }, ...rest] : null;
}

/** How much changed, line by line, since a step in a numbered list changes the lines below too. */
function changeSize(from: string, to: string): number {
  return sizeOf(typedDiff(from, to));
}

/**
 * Pick the base a native text grew from. A keystroke differs from its real
 * base by about one character, so a pre-rebuild text wins only when it
 * explains the input strictly better; ties and exact matches fall back to the
 * rebuilt text, which is what the input shows when nothing was in flight.
 */
export function selectPushBase(
  canonical: string,
  primary: PushBase,
  earlier: readonly PushBase[],
): PushBase | null {
  if (primary.text === canonical) return null;
  let best = primary;
  let size = changeSize(primary.text, canonical);
  for (const base of earlier) {
    const other = changeSize(base.text, canonical);
    if (base.text !== canonical && other < size) [best, size] = [base, other];
  }
  return best;
}

/**
 * Two-way binding between a plain-text input and the document
 * `Y.Text("markdown")`. Local edits are diffed against the text the input
 * grew from and rebased through the remote deltas that text has not seen;
 * remote merges rebuild the input once the local user pauses, with indices
 * mapped through the same deltas.
 */
export function createTextBinding(opts: TextBindingOptions): TextBinding {
  const { ydoc, origin, callbacks } = opts;
  const ytext = getMarkdownYText(ydoc);
  let cancelled = false;
  let ready = false;
  let observing = false;
  let base: PushBase = { text: "", pending: [] };
  // Kept from each rebuild until the next native text reveals which lineage the
  // input follows: a keystroke typed in the JS-to-native gap arrives on the
  // pre-rebuild text, and diffing it against the merged text would read the
  // peer's insert as a local delete.
  let earlier: PushBase[] = [];
  // Doc text as of the last observed transaction; the pre-event text a coarse
  // remote replace is refined against.
  let shadow = "";
  let pendingPush: string | null = null;
  // Room for words that waits for the first one, as a place in `pendingPush`.
  let room: Pick<Room, "start" | "end"> | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let remotePending = false;
  let remoteTimer: ReturnType<typeof setTimeout> | null = null;
  let lastLocalInputAt = 0;

  const writeDelta = (delta: Delta) => {
    let index = 0;
    for (const op of delta) {
      index = Math.min(index, ytext.length);
      if ("retain" in op) {
        index += op.retain;
      } else if ("insert" in op) {
        ytext.insert(index, op.insert);
        index += op.insert.length;
      } else {
        ytext.delete(index, Math.min(op.delete, ytext.length - index));
      }
    }
  };

  const addPending = (delta: Delta) => {
    const add = ({ text, pending }: PushBase) => ({
      text,
      pending: composeDeltas(pending, delta),
    });
    base = add(base);
    earlier = earlier.map(add);
  };

  const clearRemoteTimer = () => {
    if (remoteTimer) {
      clearTimeout(remoteTimer);
      remoteTimer = null;
    }
  };

  const revealBase = (canonical: string, from?: string) => {
    if (earlier.length === 0) return;
    const known = [base, ...earlier].find(({ text }) => text === from);
    const found = known ?? selectPushBase(canonical, base, earlier);
    if (!found) return;
    base = found;
    earlier = [];
  };

  const doPush = (canonical: string) => {
    if (!ready || canonical === base.text) return;
    const { text: from } = base;
    let { pending } = base;
    const docText = ytext.toString();
    if (applyDelta(from, pending) !== docText) {
      // Bookkeeping drifted from the doc; a fresh diff is the honest base.
      pending = fineDiff(from, docText);
    }
    const local = typedDiff(from, canonical);
    const delta = transformDelta(local, pending, false);
    const spaced = withSpace(from, local, docText, delta);
    ydoc.transact(() => {
      ydoc.getMap(MARKDOWN_MIRROR_FIELD).set(MIRROR_ACTIVE_KEY, false);
      writeDelta(spaced ?? delta);
    }, origin);
    shadow = ytext.toString();
    base = {
      text: canonical,
      pending: spaced ? fineDiff(canonical, shadow) : transformDelta(pending, local, true),
    };
    if (base.pending.length > 0) {
      remotePending = true;
      scheduleApply();
    }
  };

  const flush = () => {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    if (pendingPush !== null) {
      const canonical = pendingPush;
      pendingPush = null;
      room = null;
      doPush(canonical);
    }
  };

  const schedule = (canonical: string, from?: string) => {
    lastLocalInputAt = Date.now();
    revealBase(canonical, from);
    const last = pendingPush ?? base.text;
    const key = diffStrings(last, canonical);
    const next = roomFor(last, canonical);
    const goesOn =
      !!key && !!room && key.index >= room.start && key.index + key.deleteCount <= room.end;
    if (room && !goesOn) flush();
    if (room && next && !next.hasWords) room = { start: room.start, end: next.end };
    else {
      if (next) {
        pendingPush = next.before;
        flush();
      }
      room = next;
    }
    pendingPush = canonical;
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(
      () => {
        pushTimer = null;
        flush();
      },
      room ? WORDS_WAIT_MS : PUSH_DEBOUNCE_MS,
    );
  };

  // iOS can suspend or kill the app from inactive or background without another JS turn, so text
  // still waiting for the debounce goes into the document, its device copy and the transport now.
  const lifecycle = AppState.addEventListener("change", (state) => {
    if (state === "background" || state === "inactive") flush();
  });

  const applyNow = () => {
    clearRemoteTimer();
    if (!remotePending || cancelled) return;
    // Commit in-flight keystrokes before reading the merged doc, so the
    // rebuild below cannot silently drop them.
    flush();
    clearRemoteTimer();
    remotePending = false;
    const previous = base;
    const merged = ytext.toString();
    base = { text: merged, pending: [] };
    if (merged === callbacks.getLocalCanonical()) {
      earlier = [];
      return;
    }
    earlier = [previous, ...earlier].slice(0, MOST_EARLIER);
    callbacks.applyRemote(merged, (index) => transformIndex(index, previous.pending, true));
  };

  const change = (find: (text: string) => TextDelta | null): boolean => {
    if (!ready || cancelled) return false;
    flush();
    const found = find(ytext.toString());
    if (found) {
      const ops: Delta = [
        { retain: found.index },
        { delete: found.deleteCount },
        { insert: found.insert },
      ];
      ydoc.transact(() => {
        ydoc.getMap(MARKDOWN_MIRROR_FIELD).set(MIRROR_ACTIVE_KEY, false);
        writeDelta(ops);
      }, origin);
      shadow = ytext.toString();
      addPending(ops);
      remotePending = true;
    }
    applyNow();
    return found !== null;
  };

  const armApply = (delay: number) => {
    remoteTimer = setTimeout(() => {
      remoteTimer = null;
      if (cancelled) return;
      const sinceLocal = Date.now() - lastLocalInputAt;
      const idle = room ? WORDS_WAIT_MS : TYPING_IDLE_MS;
      if (sinceLocal < idle) {
        armApply(idle - sinceLocal);
        return;
      }
      if (callbacks.isComposing?.()) {
        armApply(COMPOSITION_RECHECK_MS);
        return;
      }
      applyNow();
    }, delay);
  };

  const scheduleApply = () => {
    if (remoteTimer || cancelled) return;
    armApply(APPLY_COALESCE_MS);
  };

  const observer = (event: YTextEvent) => {
    if (event.transaction.origin === origin) {
      shadow = ytext.toString();
      return;
    }
    const current = ytext.toString();
    let remote = refineDelta(deltaFromYjs(event.delta), shadow);
    remote =
      applyDelta(shadow, remote) === current
        ? keepPiecesWhole(remote, shadow, current)
        : fineDiff(shadow, current);
    shadow = current;
    addPending(remote);
    remotePending = true;
    scheduleApply();
  };

  void opts.whenSynced.then(() => {
    if (cancelled) return;
    const serverText = ytext.toString();
    const local = callbacks.getLocalCanonical();
    const loaded = callbacks.getLoadedCanonical();
    ready = true;
    shadow = serverText;
    ytext.observe(observer);
    observing = true;
    if (loaded !== null && local !== loaded && local !== serverText) {
      // The user typed before the handshake finished. Diff against the
      // RPC-loaded base their input actually grew from - seeding from the
      // server text would turn every character a peer added since that
      // load into a local delete and broadcast it.
      base = { text: loaded, pending: fineDiff(loaded, serverText) };
      doPush(local);
    } else {
      base = { text: serverText, pending: [] };
      if (serverText !== local) {
        const fromLocal = fineDiff(local, serverText);
        callbacks.applyRemote(serverText, (index) => transformIndex(index, fromLocal, true));
      }
    }
    opts.onLive(local === serverText || (loaded !== null && local !== loaded));
  });

  const dispose = () => {
    cancelled = true;
    lifecycle.remove();
    if (observing) ytext.unobserve(observer);
    clearRemoteTimer();
    // The pre-detach hook already flushed while the doc was live; this
    // covers effect re-runs where the session survives.
    flush();
  };

  return {
    schedule,
    flush,
    applyNow,
    change,
    dispose,
    getInputBase: () => (ready ? base.text : null),
    getText: () => (ready ? ytext.toString() : null),
  };
}
